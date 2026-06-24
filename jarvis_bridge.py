import asyncio
import json
import psutil
import websockets
import sqlite3
import os
import subprocess
import io
import pandas as pd
from pypdf import PdfReader
from docx import Document as DocxDocument

DB_PATH = "jarvis.db"

def init_db():
    conn = sqlite3.connect(DB_PATH)
    cursor = conn.cursor()
    # Memory table for persistent facts
    cursor.execute('''CREATE TABLE IF NOT EXISTS memory (
                        key TEXT PRIMARY KEY,
                        value TEXT,
                        category TEXT,
                        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP)''')
    # Knowledge base for indexed file chunks
    cursor.execute('''CREATE TABLE IF NOT EXISTS knowledge_base (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        file_name TEXT,
                        chunk_text TEXT,
                        metadata TEXT)''')
    # Workspaces for project-specific settings
    cursor.execute('''CREATE TABLE IF NOT EXISTS workspaces (
                        name TEXT PRIMARY KEY,
                        root_path TEXT,
                        config TEXT)''')
    conn.commit()
    conn.close()

init_db()

def extract_text(file_name, content_b64=None, file_path=None):
    """Extract text from various file formats."""
    text = ""
    try:
        if content_b64:
            import base64
            file_data = base64.b64decode(content_b64)
            file_io = io.BytesIO(file_data)
        elif file_path:
            file_io = open(file_path, "rb")
        else:
            return ""

        ext = os.path.splitext(file_name)[1].lower()
        if ext == ".pdf":
            reader = PdfReader(file_io)
            for page in reader.pages:
                text += (page.extract_text() or "") + "\n"
        elif ext == ".docx":
            doc = DocxDocument(file_io)
            for para in doc.paragraphs:
                text += para.text + "\n"
        elif ext in [".xlsx", ".xls"]:
            df = pd.read_excel(file_io)
            text = df.to_string()
        elif ext == ".csv":
            df = pd.read_csv(file_io)
            text = df.to_string()
        elif ext in [".txt", ".md", ".py", ".js", ".ts", ".html", ".css", ".json"]:
            if content_b64:
                text = file_data.decode("utf-8", errors="ignore")
            else:
                with open(file_path, "r", encoding="utf-8", errors="ignore") as f:
                    text = f.read()
        
        if not content_b64 and file_path:
            file_io.close()
            
    except Exception as e:
        print(f"Error extracting text from {file_name}: {e}")
    return text

async def stats_pusher(websocket):
    try:
        while True:
            cpu = psutil.cpu_percent(interval=1)
            ram = psutil.virtual_memory().percent
            disk = psutil.disk_usage('/').percent
            net = psutil.net_io_counters()
            battery = psutil.sensors_battery()
            bat_percent = round(battery.percent) if battery else 100
            power_plugged = battery.power_plugged if battery else True

            payload = {
                "type": "stats",
                "cpu": round(cpu),
                "ram": round(ram),
                "disk": round(disk),
                "battery": bat_percent,
                "plugged": power_plugged,
                "download": f"{round(net.bytes_recv / 1024 / 1024, 1)} MB",
                "upload": f"{round(net.bytes_sent / 1024 / 1024, 1)} MB",
                "latency": "12 ms"
            }
            await websocket.send(json.dumps(payload))
            await asyncio.sleep(2.5)
    except websockets.exceptions.ConnectionClosed:
        pass

def chunk_text(text, size=1500, overlap=200):
    chunks = []
    if not text: return chunks
    for i in range(0, len(text), size - overlap):
        chunks.append(text[i:i + size])
    return chunks

async def handle_message(websocket, message):
    data = json.loads(message)
    mtype = data.get("type")
    
    conn = sqlite3.connect(DB_PATH)
    cursor = conn.cursor()
    
    response = {"type": f"{mtype}_response", "id": data.get("id")}
    
    if mtype == "ping":
        response["status"] = "ok"
    
    elif mtype == "get_memory":
        cursor.execute("SELECT key, value, category FROM memory")
        response["data"] = [{"key": r[0], "value": r[1], "category": r[2]} for r in cursor.fetchall()]
        
    elif mtype == "update_memory":
        key, value = data.get("key"), data.get("value")
        category = data.get("category", "general")
        cursor.execute("INSERT OR REPLACE INTO memory (key, value, category) VALUES (?, ?, ?)", (key, value, category))
        conn.commit()
        response["status"] = "ok"
        
    elif mtype == "delete_memory":
        key = data.get("key")
        cursor.execute("DELETE FROM memory WHERE key = ?", (key,))
        conn.commit()
        response["status"] = "ok"
        
    elif mtype == "index_file":
        name = data.get("name")
        content = data.get("content") # Can be raw text or b64
        is_b64 = data.get("is_b64", False)
        
        if is_b64:
            text = extract_text(name, content_b64=content)
        else:
            text = content # Assume it's already text
            
        chunks = chunk_text(text)
        # Clear old index for this file
        cursor.execute("DELETE FROM knowledge_base WHERE file_name = ?", (name,))
        for c in chunks:
            cursor.execute("INSERT INTO knowledge_base (file_name, chunk_text) VALUES (?, ?)", (name, c))
        conn.commit()
        response["status"] = "ok"
        response["chunks"] = len(chunks)

    elif mtype == "query_kb":
        query = data.get("query", "").lower()
        # Simple keyword search
        cursor.execute("SELECT file_name, chunk_text FROM knowledge_base")
        all_chunks = cursor.fetchall()
        # Filter chunks that contain any word from the query
        words = [w for w in query.split() if len(w) > 3]
        results = []
        for fname, text in all_chunks:
            if any(w in text.lower() for w in words):
                results.append({"file": fname, "text": text[:500] + "..."}) # Snippet
                if len(results) > 5: break # Limit results
        response["data"] = results

    elif mtype == "command":
        cmd = data.get("command")
        try:
            # Run command and capture output
            result = subprocess.check_output(cmd, shell=True, stderr=subprocess.STDOUT, text=True)
            response["status"] = "success"
            response["output"] = result
        except subprocess.CalledProcessError as e:
            response["status"] = "error"
            response["output"] = e.output
            
    elif mtype == "live_execute":
        code = data.get("code")
        lang = data.get("lang", "python")
        try:
            if lang == "python":
                # Use subprocess to run python code
                with open("temp_exec.py", "w") as f:
                    f.write(code)
                result = subprocess.check_output(f"python3 temp_exec.py", shell=True, stderr=subprocess.STDOUT, text=True)
                response["status"] = "success"
                response["output"] = result
            elif lang == "javascript":
                with open("temp_exec.js", "w") as f:
                    f.write(code)
                result = subprocess.check_output(f"node temp_exec.js", shell=True, stderr=subprocess.STDOUT, text=True)
                response["status"] = "success"
                response["output"] = result
        except subprocess.CalledProcessError as e:
            response["status"] = "error"
            response["output"] = e.output
        except Exception as e:
            response["status"] = "error"
            response["output"] = str(e)

    elif mtype == "github_clone":
        repo_url = data.get("url")
        target_dir = data.get("dir", "cloned_repo")
        try:
            result = subprocess.check_output(f"git clone {repo_url} {target_dir}", shell=True, stderr=subprocess.STDOUT, text=True)
            response["status"] = "success"
            response["output"] = result
        except subprocess.CalledProcessError as e:
            response["status"] = "error"
            response["output"] = e.output
        except Exception as e:
            response["status"] = "error"
            response["output"] = str(e)
            
    elif mtype == "fs_operation":
        op = data.get("op")
        path = data.get("path", ".")
        try:
            if op == "list":
                response["files"] = os.listdir(path)
            elif op == "read":
                with open(path, "r") as f:
                    response["content"] = f.read()
            elif op == "write":
                with open(path, "w") as f:
                    f.write(data.get("content", ""))
                response["status"] = "ok"
        except Exception as e:
            response["status"] = "error"
            response["message"] = str(e)

    conn.close()
    await websocket.send(json.dumps(response))

async def bridge_handler(websocket):
    print(f"✅ JARVIS Dashboard connected: {websocket.remote_address}")
    
    # Start the background task for stats
    pusher_task = asyncio.create_task(stats_pusher(websocket))
    
    try:
        async for message in websocket:
            await handle_message(websocket, message)
    except websockets.exceptions.ConnectionClosed:
        print("❌ Dashboard disconnected")
    finally:
        pusher_task.cancel()

async def main():
    print("🚀 JARVIS Bridge running on ws://localhost:8765")
    async with websockets.serve(bridge_handler, "localhost", 8765):
        await asyncio.Future()  # run forever

asyncio.run(main())