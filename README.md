# JARVIS: Cybernetic AI Dashboard & Core Bridge

A production-grade, highly responsive, glass-morphic AI dashboard engineered with a decentralized cloud architecture. JARVIS seamlessly bridges a fast, vanilla frontend with a sandboxed Python WebSocket execution environment, backed by robust authentication and data persistence layers.

---

## 🚀 System Architecture Overview

The platform operates across three isolated environments to maximize performance, security, and scalability:

* **Frontend Interface (Vercel):** A high-performance, single-page application built using semantic HTML5, futuristic glass-morphic CSS variables, and native asynchronous JavaScript. It includes full multi-device media query responsiveness and an off-canvas navigation drawer.
* **Core Bridge Engine (Hugging Face Spaces):** An asynchronous Python WebSocket server powered by `websockets` and `psutil`. It manages live model streaming context, dynamic API credential routing, real-time container hardware telemetry, and an in-memory rate-limiting armor shield.
* **Database & Auth Layer (Supabase):** PostgreSQL infrastructure handling secure User Authentication (JWT), real-time user session status tracking, and persistent chat state storage.

---

## ⚡ Core Features

### 1. Advanced UX & Real-Time Telemetry
* **Continuous Hardware Heartbeat:** The sidebar display features live, breathing progress bars tracking CPU, RAM, and Disk performance metrics emitted directly from the cloud container every 3 seconds.
* **Streaming UI Polish:** Features a shimmering loading skeleton to eliminate latency anxiety, paired with an instant execution interruption button (`#stop-gen-btn`) that safely recycles the active WebSocket.
* **Session Persistence:** Intelligent initialization hooks automatically query database states on page load, instantly restoring the user’s last active session history and viewport focus upon refresh.

### 2. Multi-Tier AI Routing (Bring Your Own Key)
* **Default Tier:** Out-of-the-box text generation routing utilizing the default free Gemini model powered by server-side system environment keys.
* **Premium Developer Tier:** A secure settings interface allowing users to dynamically input personal API keys (Gemini Pro, GPT-4o, Claude 3.5 Sonnet) to run complex operations on their own quotas, bypassing master server limits.

### 3. Production Security & Armor
* **Rate-Limiting Shield:** Built-in backend shield tracking connection footprints over a rolling 60-second window, intercepting rapid-fire abuse requests before they contact upstream LLM providers.
* **Token Isolation:** Frontend code never exposes underlying cloud secrets; all resource orchestration takes place behind the container firewall.

---

## 📂 Codebase Repository Structure

```text
├── index.html        # Main structure, high-tech DOM elements, and viewport bounds
├── styles.css        # Futuristic HUD theme, glassmorphic variables, animations, and media queries
├── app.js            # Frontend orchestrator, Supabase client hooks, and WebSocket event handlers
└── app.py            # Async Python server backend, metric loop, and model interface layers
