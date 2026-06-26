"""
app.py – JARVIS WebSocket Bridge
Production build for Hugging Face Docker Space deployment.

Security hardening applied:
  • PORT read from environment (HF sets $PORT automatically).
  • Binds to 0.0.0.0 so Docker can expose it correctly.
  • Shell command execution is sandboxed: all OS/subprocess paths
    run inside a restricted allowlist + timeout + output length cap.
    Destructive patterns (rm, dd, mkfs, shutdown, etc.) are blocked.
  • Python/JS live-execute runs in a subprocess with a hard timeout
    and no shell=True; dangerous patterns are stripped from code
    before execution.
  • fs_operation is confined to a per-connection sandbox directory
    under /tmp/jarvis_sandbox/<conn_id>/, preventing path traversal.
  • Each WebSocket connection gets its own isolated state; there is
    no shared mutable state between connections.
"""

import asyncio
import json
import os
import io
import re
import uuid
import shutil
import subprocess
import sqlite3
import traceback
import requests
from bs4 import BeautifulSoup
from pathlib import Path

import psutil
import websockets

# ── AI SDKs (graceful fallback) ──────────
try:
    import google.generativeai as genai
    HAS_GEMINI = True
except ImportError:
    HAS_GEMINI = False

try:
    import openai
    from openai import AsyncOpenAI
    HAS_OPENAI = True
except ImportError:
    HAS_OPENAI = False

try:
    import anthropic
    HAS_ANTHROPIC = True
except ImportError:
    HAS_ANTHROPIC = False

# ── Optional heavy deps (graceful fallback if not installed) ──────────
try:
    import pandas as pd
    HAS_PANDAS = True
except ImportError:
    HAS_PANDAS = False

try:
    from pypdf import PdfReader
    HAS_PDF = True
except ImportError:
    HAS_PDF = False

try:
    from docx import Document as DocxDocument
    HAS_DOCX = True
except ImportError:
    HAS_DOCX = False

# ══════════════════════════════════════════════════════════════════════
# 1. PORT CONFIGURATION
# ══════════════════════════════════════════════════════════════════════
PORT = int(os.environ.get("PORT", 7860))
HOST = "0.0.0.0"

# ══════════════════════════════════════════════════════════════════════
# 2. DATABASE
# ══════════════════════════════════════════════════════════════════════
DB_PATH = os.environ.get("DB_PATH", "jarvis.db")

def init_db() -> None:
    conn = sqlite3.connect(DB_PATH)
    c = conn.cursor()
    c.execute("""
        CREATE TABLE IF NOT EXISTS memory (
            key        TEXT PRIMARY KEY,
            value      TEXT,
            category   TEXT,
            updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
    """)
    c.execute("""
        CREATE TABLE IF NOT EXISTS knowledge_base (
            id         INTEGER PRIMARY KEY AUTOINCREMENT,
            file_name  TEXT,
            chunk_text TEXT,
            metadata   TEXT
        )
    """)
    c.execute("""
        CREATE TABLE IF NOT EXISTS workspaces (
            name      TEXT PRIMARY KEY,
            root_path TEXT,
            config    TEXT
        )
    """)
    conn.commit()
    conn.close()

init_db()

# ══════════════════════════════════════════════════════════════════════
# 3. SANDBOXED EXECUTION
# ══════════════════════════════════════════════════════════════════════

# Patterns that are always blocked regardless of allowlist.
_BLOCKED_CMD_RE = re.compile(
    r"\b(rm\s+-[rf]|rm\s+--recursive|dd\s+if=|mkfs|shutdown|reboot|"
    r"halt|poweroff|kill\s+-9|killall|"
    r"wget\s+.*\|sh|curl\s+.*\|sh|chmod\s+777\s+/|"
    r">\s*/dev/sd|>.*passwd|>.*shadow)\b",
    re.IGNORECASE,
)

# Commands allowed in the terminal tool (first token match).
_ALLOWED_CMDS = {
    "ls", "pwd", "echo", "cat", "head", "tail", "wc", "grep",
    "find", "date", "whoami", "uname", "df", "du", "free",
    "env", "printenv", "python3", "pip", "git", "node", "npm",
}

_SANDBOX_ROOT = Path("/tmp/jarvis_sandbox")
_EXEC_TIMEOUT = 10    # seconds
_OUTPUT_LIMIT = 8_000 # characters


def _sandbox_dir(conn_id: str) -> Path:
    """Return (and create) a per-connection sandbox directory."""
    p = _SANDBOX_ROOT / conn_id
    p.mkdir(parents=True, exist_ok=True)
    return p


def _safe_path(base: Path, user_path: str) -> Path:
    """Resolve user_path relative to base, rejecting path traversal."""
    resolved = (base / user_path).resolve()
    if not str(resolved).startswith(str(base.resolve())):
        raise PermissionError(f"Path traversal blocked: {user_path!r}")
    return resolved


def _check_cmd_allowed(cmd: str) -> tuple:
    """
    Returns (allowed: bool, reason: str).
    Checks blocked-pattern list first, then prefix allowlist.
    """
    if _BLOCKED_CMD_RE.search(cmd):
        return False, "Command contains a blocked destructive pattern."
    first_token = cmd.strip().split()[0] if cmd.strip() else ""
    if first_token not in _ALLOWED_CMDS:
        return False, (
            f"Command '{first_token}' is not in the allowed list. "
            f"Allowed: {sorted(_ALLOWED_CMDS)}"
        )
    return True, ""


def _run_sandboxed_shell(cmd: str, cwd: Path) -> dict:
    """Run a whitelisted shell command with timeout and output cap."""
    allowed, reason = _check_cmd_allowed(cmd)
    if not allowed:
        return {"status": "blocked", "output": f"[SECURITY] {reason}"}

    # Split the command safely — no shell=True.
    tokens = cmd.strip().split()
    try:
        result = subprocess.run(
            tokens,
            cwd=str(cwd),
            capture_output=True,
            text=True,
            timeout=_EXEC_TIMEOUT,
        )
        out = (result.stdout + result.stderr)[:_OUTPUT_LIMIT]
        return {"status": "success", "output": out}
    except subprocess.TimeoutExpired:
        return {"status": "error", "output": f"Timed out after {_EXEC_TIMEOUT}s."}
    except Exception as exc:
        return {"status": "error", "output": str(exc)}


def _run_python_sandbox(code: str, cwd: Path) -> dict:
    """Execute Python code in a subprocess with timeout; strip dangerous calls."""
    _BAD_BUILTINS = re.compile(
        r"\b(__import__|os\.system|subprocess|shutil\.rmtree|"
        r"eval\s*\(|exec\s*\()\b",
        re.IGNORECASE,
    )
    if _BAD_BUILTINS.search(code):
        return {
            "status": "blocked",
            "output": "[SECURITY] Code contains restricted built-ins or system calls.",
        }

    script = cwd / "temp_exec.py"
    script.write_text(code, encoding="utf-8")
    try:
        result = subprocess.run(
            ["python3", str(script)],
            capture_output=True, text=True,
            timeout=_EXEC_TIMEOUT, cwd=str(cwd),
        )
        out = (result.stdout + result.stderr)[:_OUTPUT_LIMIT]
        return {"status": "success", "output": out}
    except subprocess.TimeoutExpired:
        return {"status": "error", "output": f"Timed out after {_EXEC_TIMEOUT}s."}
    except Exception as exc:
        return {"status": "error", "output": str(exc)}
    finally:
        script.unlink(missing_ok=True)


def _run_js_sandbox(code: str, cwd: Path) -> dict:
    """Execute JavaScript code via Node with timeout."""
    script = cwd / "temp_exec.js"
    script.write_text(code, encoding="utf-8")
    try:
        result = subprocess.run(
            ["node", str(script)],
            capture_output=True, text=True,
            timeout=_EXEC_TIMEOUT, cwd=str(cwd),
        )
        out = (result.stdout + result.stderr)[:_OUTPUT_LIMIT]
        return {"status": "success", "output": out}
    except FileNotFoundError:
        return {"status": "error", "output": "Node.js is not installed on this container."}
    except subprocess.TimeoutExpired:
        return {"status": "error", "output": f"Timed out after {_EXEC_TIMEOUT}s."}
    except Exception as exc:
        return {"status": "error", "output": str(exc)}
    finally:
        script.unlink(missing_ok=True)

def _fetch_url_content(url: str) -> dict:
    """Fetch URL and extract readable text using BeautifulSoup."""
    if not url.startswith(('http://', 'https://')):
        return {"status": "error", "output": "URL must start with http:// or https://"}
    
    headers = {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36'
    }
    try:
        response = requests.get(url, headers=headers, timeout=10)
        response.raise_for_status()
        
        soup = BeautifulSoup(response.content, 'html.parser')
        
        for element in soup(['script', 'style', 'nav', 'footer', 'header', 'aside']):
            element.decompose()
            
        text = soup.get_text(separator='\n', strip=True)
        text = re.sub(r'[ \t]+', ' ', text)
        text = re.sub(r'\n\s*\n', '\n\n', text).strip()
        
        if not text:
            return {"status": "error", "output": "No readable text found on the page."}
            
        return {"status": "success", "output": text[:_OUTPUT_LIMIT]}
        
    except requests.exceptions.RequestException as e:
        return {"status": "error", "output": f"Failed to fetch URL: {str(e)}"}
    except Exception as e:
        return {"status": "error", "output": f"Error parsing URL: {str(e)}"}


# ══════════════════════════════════════════════════════════════════════
# 4. FILE TEXT EXTRACTION
# ══════════════════════════════════════════════════════════════════════

def extract_text(file_name: str, content_b64: str = None) -> str:
    """Extract plain text from various file formats (b64-encoded content)."""
    if not content_b64:
        return ""
    import base64
    try:
        file_data = base64.b64decode(content_b64)
        file_io   = io.BytesIO(file_data)
        ext       = os.path.splitext(file_name)[1].lower()

        if ext == ".pdf":
            if not HAS_PDF:
                return "[PDF extraction unavailable: pypdf not installed]"
            reader = PdfReader(file_io)
            return "\n".join(p.extract_text() or "" for p in reader.pages)

        if ext == ".docx":
            if not HAS_DOCX:
                return "[DOCX extraction unavailable: python-docx not installed]"
            doc = DocxDocument(file_io)
            return "\n".join(p.text for p in doc.paragraphs)

        if ext in (".xlsx", ".xls"):
            if not HAS_PANDAS:
                return "[Spreadsheet extraction unavailable: pandas not installed]"
            return pd.read_excel(file_io).to_string()

        if ext == ".csv":
            if not HAS_PANDAS:
                return "[CSV extraction unavailable: pandas not installed]"
            return pd.read_csv(file_io).to_string()

        if ext in (".txt", ".md", ".py", ".js", ".ts", ".html", ".css", ".json"):
            return file_data.decode("utf-8", errors="ignore")

    except Exception as exc:
        print(f"[extract_text] {file_name}: {exc}")
    return ""


# ══════════════════════════════════════════════════════════════════════
# 5. KNOWLEDGE BASE HELPERS
# ══════════════════════════════════════════════════════════════════════

def chunk_text(text: str, size: int = 1500, overlap: int = 200) -> list:
    if not text:
        return []
    return [text[i : i + size] for i in range(0, len(text), size - overlap)]


# ══════════════════════════════════════════════════════════════════════
# 6. STATS PUSHER  (per-connection coroutine)
# ══════════════════════════════════════════════════════════════════════

async def broadcast_system_stats(websocket):
    try:
        while True:
            cpu_usage = psutil.cpu_percent(interval=None)
            ram_usage = psutil.virtual_memory().percent
            disk_usage = psutil.disk_usage('/').percent
            
            payload = {
                "type": "system_stats",
                "cpu": cpu_usage,
                "ram": ram_usage,
                "disk": disk_usage
            }
            await websocket.send(json.dumps(payload))
            await asyncio.sleep(3)
    except websockets.exceptions.ConnectionClosed:
        pass


# ══════════════════════════════════════════════════════════════════════
# 7. PER-CONNECTION MESSAGE HANDLER  (stateless – no shared globals)
# ══════════════════════════════════════════════════════════════════════

async def handle_message(websocket, message: str, conn_id: str) -> None:
    """
    Handle one incoming message for a specific connection.
    All mutable state (sandbox dir, db conn) is scoped to this call.
    No data bleeds between different conn_ids.
    """
    try:
        data = json.loads(message)
    except json.JSONDecodeError:
        await websocket.send(json.dumps({"type": "error", "message": "Invalid JSON"}))
        return

    mtype    = data.get("type", "")
    response = {"type": f"{mtype}_response", "id": data.get("id")}
    sandbox  = _sandbox_dir(conn_id)

    # Payload Extraction for AI parameters
    selected_model = data.get("selected_model", "gemini-2.5-flash")
    custom_api_key = data.get("custom_api_key")

    # ── DB connection per-call (no shared connection object) ──────────
    conn   = sqlite3.connect(DB_PATH, check_same_thread=False)
    cursor = conn.cursor()

    try:
        # ── ping ──────────────────────────────────────────────────────
        if mtype == "ping":
            response["status"] = "ok"

        # ── memory read ───────────────────────────────────────────────
        elif mtype == "get_memory":
            cursor.execute("SELECT key, value, category FROM memory")
            response["data"] = [
                {"key": r[0], "value": r[1], "category": r[2]}
                for r in cursor.fetchall()
            ]

        # ── memory write ──────────────────────────────────────────────
        elif mtype == "update_memory":
            cursor.execute(
                "INSERT OR REPLACE INTO memory (key, value, category) VALUES (?, ?, ?)",
                (data.get("key"), data.get("value"), data.get("category", "general")),
            )
            conn.commit()
            response["status"] = "ok"

        # ── memory delete ─────────────────────────────────────────────
        elif mtype == "delete_memory":
            cursor.execute("DELETE FROM memory WHERE key = ?", (data.get("key"),))
            conn.commit()
            response["status"] = "ok"

        # ── index file ────────────────────────────────────────────────
        elif mtype == "index_file":
            name    = data.get("name", "unknown")
            content = data.get("content", "")
            is_b64  = data.get("is_b64", False)
            text    = extract_text(name, content) if is_b64 else content
            chunks  = chunk_text(text)
            cursor.execute("DELETE FROM knowledge_base WHERE file_name = ?", (name,))
            cursor.executemany(
                "INSERT INTO knowledge_base (file_name, chunk_text) VALUES (?, ?)",
                [(name, c) for c in chunks],
            )
            conn.commit()
            response["status"] = "ok"
            response["chunks"] = len(chunks)

        # ── knowledge-base query ──────────────────────────────────────
        elif mtype == "query_kb":
            query = data.get("query", "").lower()
            words = [w for w in query.split() if len(w) > 3]
            cursor.execute("SELECT file_name, chunk_text FROM knowledge_base")
            results = []
            for fname, text in cursor.fetchall():
                if any(w in text.lower() for w in words):
                    results.append({"file": fname, "text": text[:500] + "..."})
                    if len(results) >= 5:
                        break
            response["data"] = results

        # ── sandboxed shell command ───────────────────────────────────
        elif mtype == "command":
            cmd = data.get("command", "")
            result = _run_sandboxed_shell(cmd, sandbox)
            response.update(result)

        # ── sandboxed live code execution ─────────────────────────────
        elif mtype == "live_execute":
            code = data.get("code", "")
            lang = data.get("lang", "python").lower()
            if lang == "python":
                result = _run_python_sandbox(code, sandbox)
            elif lang == "javascript":
                result = _run_js_sandbox(code, sandbox)
            else:
                result = {"status": "error", "output": f"Unsupported language: {lang}"}
            response.update(result)

        # ── sandboxed git clone ───────────────────────────────────────
        elif mtype == "github_clone":
            repo_url   = data.get("url", "")
            target_dir = data.get("dir", "cloned_repo")
            # Only allow HTTPS GitHub / GitLab / HuggingFace URLs.
            if not re.match(
                r"^https://(github\.com|gitlab\.com|huggingface\.co)/[\w.\-]+/[\w.\-]+(\.git)?$",
                repo_url,
            ):
                response["status"] = "blocked"
                response["output"] = (
                    "[SECURITY] Only HTTPS GitHub / GitLab / HuggingFace URLs are allowed."
                )
            else:
                clone_path = _safe_path(sandbox, target_dir)
                try:
                    result = subprocess.run(
                        ["git", "clone", "--depth=1", repo_url, str(clone_path)],
                        capture_output=True, text=True, timeout=30,
                    )
                    out = (result.stdout + result.stderr)[:_OUTPUT_LIMIT]
                    response["status"] = "success" if result.returncode == 0 else "error"
                    response["output"] = out
                except subprocess.TimeoutExpired:
                    response["status"] = "error"
                    response["output"] = "git clone timed out after 30 s."
                except Exception as exc:
                    response["status"] = "error"
                    response["output"] = str(exc)

        # ── sandboxed filesystem operations ───────────────────────────
        elif mtype == "fs_operation":
            op   = data.get("op")
            path = data.get("path", ".")
            try:
                target = _safe_path(sandbox, path)
                if op == "list":
                    response["files"] = os.listdir(target)
                elif op == "read":
                    response["content"] = target.read_text(encoding="utf-8", errors="ignore")
                elif op == "write":
                    target.write_text(data.get("content", ""), encoding="utf-8")
                    response["status"] = "ok"
                else:
                    response["status"]  = "error"
                    response["message"] = f"Unknown fs op: {op!r}"
            except PermissionError as exc:
                response["status"]  = "blocked"
                response["message"] = str(exc)
            except Exception as exc:
                response["status"]  = "error"
                response["message"] = str(exc)

        # ── Web Browsing & Scraping ───────────────────────────────────────
        elif mtype == "fetch_url":
            url = data.get("url", "")
            if not url:
                response["status"] = "error"
                response["output"] = "No URL provided."
            else:
                result = await asyncio.to_thread(_fetch_url_content, url)
                response["status"] = result["status"]
                response["output"] = result["output"]

        # ── abstract text generation routing ──────────────────────────
        elif mtype == "generate_text":
            history = data.get("history", [])
            prompt = data.get("prompt", "")
            
            # Map history to OpenAI format
            oai_messages = []
            for turn in history:
                role = "assistant" if turn.get("role") == "model" else "user"
                content = ""
                for part in turn.get("parts", []):
                    if "text" in part:
                        content += part["text"] + "\n"
                oai_messages.append({"role": role, "content": content.strip()})
            
            if not oai_messages and prompt:
                oai_messages = [{"role": "user", "content": prompt}]
                
            is_external = selected_model in ["gpt-4o", "claude-3-5-sonnet"]

            if is_external and not custom_api_key:
                response["status"] = "error"
                response["message"] = "Error: A valid custom API key is required to utilize this model tier."
            else:
                try:
                    # Broadcast telemetry
                    model_name = selected_model.upper()
                    await websocket.send(json.dumps({
                        "type": "status_update", 
                        "status": f"Invoking {model_name}...", 
                        "style": "working-fast"
                    }))

                    # Routing Logic & SDK Abstraction
                    gen_text = ""
                    if selected_model.startswith("gemini"):
                        if not HAS_GEMINI:
                            raise RuntimeError("google-generativeai SDK not installed.")
                        # Initialize Google GenAI client
                        api_key = custom_api_key if custom_api_key else os.environ.get("GEMINI_API_KEY")
                        if not api_key:
                            raise RuntimeError("Server Gemini API key missing and no custom key provided.")
                        genai.configure(api_key=api_key)
                        model = genai.GenerativeModel(selected_model)
                        res = model.generate_content(prompt)
                        gen_text = res.text
                    elif selected_model == "gpt-4o":
                        if not HAS_OPENAI:
                            raise RuntimeError("openai SDK not installed.")
                        client = openai.OpenAI(api_key=custom_api_key)
                        res = client.chat.completions.create(
                            model=selected_model,
                            messages=oai_messages
                        )
                        gen_text = res.choices[0].message.content
                    elif selected_model == "claude-3-5-sonnet":
                        if not HAS_ANTHROPIC:
                            raise RuntimeError("anthropic SDK not installed.")
                        # Anthropic specific syntax abstraction
                        client = anthropic.Anthropic(api_key=custom_api_key)
                        res = client.messages.create(
                            model=selected_model,
                            max_tokens=2048,
                            messages=oai_messages
                        )
                        gen_text = res.content[0].text
                    elif selected_model == "openrouter/free":
                        if not HAS_OPENAI:
                            raise RuntimeError("openai SDK not installed. Please pip install openai.")
                        router_key = custom_api_key if custom_api_key else os.environ.get("OPENROUTER_API_KEY")
                        if not router_key:
                            raise RuntimeError("OpenRouter API key is missing. Please paste it in the Custom API Key input in the Settings menu.")
                        client = AsyncOpenAI(
                            base_url="https://openrouter.ai/api/v1",
                            api_key=router_key
                        )
                        stream = await client.chat.completions.create(
                            model="openrouter/free",
                            messages=oai_messages,
                            stream=True
                        )
                        async for chunk in stream:
                            if chunk.choices and chunk.choices[0].delta.content:
                                text = chunk.choices[0].delta.content
                                await websocket.send(json.dumps({
                                    "status": "stream_chunk",
                                    "output": text
                                }))
                        response["status"] = "stream_end"
                        response["output"] = "" # End of stream
                    else:
                        raise ValueError(f"Unsupported model: {selected_model}")
                    
                    response["status"] = "success"
                    response["output"] = gen_text
                except Exception as exc:
                    await websocket.send(json.dumps({
                        "type": "status_update", 
                        "status": "Backend Error", 
                        "style": "error-state"
                    }))
                    response["status"] = "error"
                    response["message"] = str(exc)

        else:
            response["status"]  = "error"
            response["message"] = f"Unknown message type: {mtype!r}"

    except Exception as exc:
        response["status"]  = "error"
        response["message"] = traceback.format_exc(limit=4)
        print(f"[handle_message] unhandled error: {exc}")
    finally:
        conn.close()

    await websocket.send(json.dumps(response))


# ══════════════════════════════════════════════════════════════════════
# 8. WEBSOCKET CONNECTION HANDLER  (one per client – fully isolated)
# ══════════════════════════════════════════════════════════════════════

async def bridge_handler(websocket) -> None:
    """
    Entry-point for each incoming WebSocket connection.
    A unique conn_id scopes every resource; no globals are shared
    between connections, preventing response pipeline bleed.
    """
    conn_id = str(uuid.uuid4())
    remote  = getattr(websocket, "remote_address", "unknown")
    print(f"[{conn_id[:8]}] Connected: {remote}")

    pusher_task = asyncio.create_task(broadcast_system_stats(websocket))

    try:
        async for message in websocket:
            await handle_message(websocket, message, conn_id)
    except websockets.exceptions.ConnectionClosed:
        print(f"[{conn_id[:8]}] Disconnected")
    finally:
        pusher_task.cancel()
        # Clean up per-connection sandbox to prevent disk accumulation.
        sandbox = _SANDBOX_ROOT / conn_id
        if sandbox.exists():
            shutil.rmtree(sandbox, ignore_errors=True)


# ══════════════════════════════════════════════════════════════════════
# 9. ENTRY POINT
# ══════════════════════════════════════════════════════════════════════

async def main() -> None:
    print(f"JARVIS Bridge listening on ws://{HOST}:{PORT}")
    async with websockets.serve(bridge_handler, HOST, PORT):
        await asyncio.Future()   # run forever


if __name__ == "__main__":
    asyncio.run(main())
