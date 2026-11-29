# 🐛 Code-D-Buggy

**Code-D-Buggy** is a multi-language code execution and memory visualization platform that helps developers understand how programs execute internally.

It supports **8 programming languages** — Python, Java, JavaScript, C, C++, C#, Go, and Rust — using native compilers, runtime debuggers, and language-specific tracing engines.

Code-D-Buggy visualizes program execution step by step, including:

- Call stack frames and local variables
- Heap memory and object relationships
- Pointer references and memory connections
- Standard output and runtime exceptions
- Execution counts and line-by-line heatmaps
- Interactive debugging with breakpoints and step controls

---

## 🚀 Features

### 🌐 Multi-Language Support

Execute and visualize code written in:

- Python
- Java
- JavaScript
- C
- C++
- C#
- Go
- Rust

### 🧠 Memory Visualization

- Visualizes stack frames and heap objects.
- Displays lists, dictionaries/maps, sets, structs, and class instances.
- Supports binary trees and linked lists.
- Draws SVG pointer arrows between referenced objects.
- Tracks local variables, return values, and exceptions.

### 🐞 Interactive Debugging

- Set breakpoints directly in the code editor.
- View execution-count heatmaps.
- Inspect variables using watch expressions.
- Provide custom `stdin` input.
- Navigate execution using:
  - First
  - Previous
  - Play
  - Next
  - Last
  - Jump to breakpoint

### ⚡ Native Execution and Tracing

Code-D-Buggy uses actual language runtimes and debugging tools rather than simulated execution.

### 🔒 Execution Sandboxing

- Source code size restrictions.
- Execution step limits.
- CPU and memory limits.
- User-code execution time limits.
- Blocks network server, socket, and subprocess APIs.
- Configurable resource presets.

---

## 🏗️ Tech Stack

| Component | Technologies |
| --- | --- |
| Frontend | React, TypeScript, Vite |
| Styling | Tailwind CSS |
| Backend | Java 25, Spring Boot |
| Tracing | Python, Java JDI, V8 Inspector, GDB, Delve |
| Compilers | javac, gcc, g++, rustc, go |
| Runtime | CPython, Node.js, .NET 8 |
| Containerization | Docker, Docker Compose |
| Dev tooling | `concurrently` (runs backend + frontend with one command) |

---

## ⚙️ How It Works

### 1\. Frontend — React + TypeScript + Vite

The frontend provides an interactive code editor and memory visualization interface.

Main responsibilities:

- Split-pane code editor.
- Line-level breakpoints.
- Execution heatmaps.
- Watch expressions.
- Standard input support.
- Step-by-step execution controls.
- Frames & Objects (Heap) visualization canvas.

The frontend communicates with the backend through:

- `POST /api/execute` — Executes code and returns the execution trace.
- `GET /api/health` — Checks backend and runtime availability.

### 2\. Backend API — Java 25 + Spring Boot

The backend manages execution requests and coordinates the language-specific tracers.

Main responsibilities:

- Receives execution requests through `ExecutionController`.
- Validates source code through `ExecutionService`.
- Enforces source size restrictions.
- Blocks restricted networking, socket, server, and subprocess APIs.
- Dispatches execution requests to `tracers/run_trace.py`.
- Returns structured JSON execution traces to the frontend.

### 3\. Native Language Tracers

Each language uses its corresponding runtime or debugging interface.

| Language | Tracer | Execution / Debugging Technology |
| --- | --- | --- |
| Python | `py_tracer.py` | CPython `sys.settrace()` |
| JavaScript | `js_tracer.mjs` | V8 Inspector / Chrome DevTools Protocol |
| Java | `java_tracer.py`, `JavaJdiTracer.java` | Java Debug Interface (JDI) |
| C | `gdb_mi_tracer.py` | GCC + GDB |
| C++ | `gdb_mi_tracer.py` | G++ + GDB |
| Rust | `gdb_mi_tracer.py` | Rustc + GDB |
| Go | `go_tracer.py` | Go compiler + Delve |
| C# | `csharp_tracer.py` | .NET 8 |

#### Python

Uses CPython's `sys.settrace()` to capture:

- Execution frames.
- Local variables.
- Heap objects.
- Return values.
- Exceptions.

#### JavaScript

Uses `node --check` for syntax validation and the V8 Inspector Chrome DevTools Protocol for step-by-step execution tracing.

#### Java

Compiles using `javac -g` and attaches through Java Debug Interface (JDI).

Supports inspection of Java collections, including:

- ArrayList
- LinkedList
- PriorityQueue
- HashMap
- TreeMap
- HashSet
- TreeSet

#### C, C++ and Rust

Uses GDB-based tracing with debug symbols and disabled compiler optimizations.

- C: `gcc`
- C++: `g++`
- Rust: `rustc`

Captures stack variables, pointers, structures, and supported STL/Rust containers.

#### Go

Uses:

- `go build -gcflags=all=-N -l`
- Delve (`dlv`) in headless JSON-RPC mode.

#### C#

Uses .NET 8 to build and execute programs with configured garbage collector heap limits.

### 4\. Resource Sandboxing

Resource configurations are centralized in:

`backend/tracers/sandbox_limits.py`

Available presets:

| Preset | Memory Limit |
| --- | --- |
| `FREE_512MB` | 512 MB |
| `STARTER_1GB` | 1 GB |
| `PRO_2GB` | 2 GB |
| `LOCAL_DEV` | Local development configuration |

The sandbox configuration controls execution step limits, memory limits, CPU limits, and user-code execution time limits (excluding compilation time).

---

## 📁 Project Structure

```text
Code-D-Buggy/
├── backend/
│   ├── src/main/java/com/codedbuggy/
│   │   ├── config/          # CORS configuration
│   │   ├── controller/      # REST API endpoints (/api/execute, /api/health)
│   │   ├── dto/             # Request/response models
│   │   └── service/         # Validation and tracer orchestration
│   ├── tracers/
│   │   ├── run_trace.py     # Unified tracer dispatcher & health check
│   │   ├── sandbox_limits.py# Centralized TLE, memory, CPU & step presets
│   │   ├── py_tracer.py
│   │   ├── js_tracer.mjs
│   │   ├── java_tracer.py
│   │   ├── JavaJdiTracer.java
│   │   ├── gdb_mi_tracer.py
│   │   ├── go_tracer.py
│   │   └── csharp_tracer.py
│   ├── Dockerfile
│   └── pom.xml
├── frontend/
│   ├── src/
│   │   ├── components/
│   │   │   ├── CodeDBuggyApp.tsx
│   │   │   └── VisualizerCanvas.tsx
│   │   ├── data/            # Language starters and algorithm presets
│   │   ├── lib/             # Backend API client
│   │   ├── styles/          # Theme and scrollbar styles
│   │   └── types/           # TypeScript trace interfaces
│   ├── .env-frontend
│   ├── Dockerfile
│   ├── index.html
│   └── package.json
├── docker-compose.yml
├── package.json             # Root scripts: runs backend + frontend together
└── LICENSE
```

---

## 🛠️ Running Locally

There are three ways to run Code-D-Buggy:

| Option | Best for | Needs Docker? |
| --- | --- | --- |
| [Option 1: Docker Compose](#option-1-docker-compose-recommended) | Full language support with zero setup | ✅ Yes |
| [Option 2: One-Command Setup (npm)](#option-2-one-command-setup-npm-no-docker) | Running without Docker, single terminal | ❌ No |
| [Option 3: Manual Setup](#option-3-manual-setup-two-terminals) | Full control, two separate terminals | ❌ No |

> 💡 **Windows users:** use [WSL](https://learn.microsoft.com/windows/wsl/install) (Ubuntu recommended) for Options 2 and 3, since the tracers rely on Linux tools like GDB.

---

### Option 1: Docker Compose (Recommended)

Docker Compose is the recommended approach because it starts both frontend and backend containers with all language runtimes already configured.

**Prerequisites**

- Docker
- Docker Compose

1\. Clone the repository

```bash
git clone https://github.com/ChanduDevelops/Code-D-Buggy-v1.git
cd Code-D-Buggy-v1
```

2\. Build and start the containers

```bash
docker-compose up --build
```

3\. Open the application

| Service | URL |
| --- | --- |
| Frontend | [http://localhost:5176](http://localhost:5176) |
| Backend Health Check | [http://localhost:9080/api/health](http://localhost:9080/api/health) |

The application is now ready to use.

---

### Option 2: One-Command Setup (npm, no Docker)

Don't have Docker, or not familiar with it? No problem. The project root has a `package.json` that uses [`concurrently`](https://www.npmjs.com/package/concurrently) to start the **backend** and **frontend** together in a single terminal.

**Prerequisites**

- Java 25 (JDK)
- Maven
- Python 3
- Node.js (v20+ / v26 LTS)

**Optional dependencies for full language support**

- GCC, G++, GDB (C / C++ / Rust tracing)
- Rustc
- Go and Delve (`dlv`)
- .NET 8 SDK (`dotnet`)

Without the optional dependencies, the corresponding language tracers may not be available.

1\. Clone the repository

```bash
git clone https://github.com/ChanduDevelops/Code-D-Buggy-v1.git
cd Code-D-Buggy-v1
```

2\. Install dependencies (run from the project root)

```bash
npm install
npm install --prefix frontend
```

The first command installs `concurrently` at the root; the second installs the frontend's dependencies.

3\. Start everything

```bash
npm run dev
```

This runs both services side by side, with color-coded logs:

| Label | Color | Command | URL |
| --- | --- | --- | --- |
| `API` | 🔵 blue | `cd backend && mvn spring-boot:run` | [http://localhost:9080](http://localhost:9080) |
| `WEB` | 🟢 green | `cd frontend && npm run dev` | [http://localhost:5176](http://localhost:5176) |

4\. Open the application

Visit [http://localhost:5176](http://localhost:5176), select a language, write or paste your code, and click **Visualize**.

Press `Ctrl + C` once to stop both the backend and the frontend.

> ⏳ The first run may take a few minutes while Maven downloads the backend dependencies. The frontend will load before the API is ready, so if you see a connection error at first, wait for the `API` log to show Spring Boot has started and refresh.

---

### Option 3: Manual Setup (two terminals)

Use this if you prefer to run and monitor each service separately. Prerequisites are the same as [Option 2](#option-2-one-command-setup-npm-no-docker).

#### Step 1: Start the Backend

Open a terminal and navigate to the backend directory:

```bash
cd backend
```

Start the Spring Boot application:

```bash
mvn spring-boot:run
```

The backend will run on:

```text
http://localhost:9080
```

**Optional: Configure Resource Presets**

To change the sandbox resource configuration, edit:

```text
backend/tracers/sandbox_limits.py
```

Modify `ACTIVE_PRESET` to select a preset such as:

```python
ACTIVE_PRESET = "LOCAL_DEV"
```

Alternatively, set the environment variable before starting Maven:

```bash
CDB_SANDBOX_PRESET=LOCAL_DEV mvn spring-boot:run
```

#### Step 2: Configure & Start the Frontend

Open a second terminal and navigate to the frontend directory:

```bash
cd frontend
```

Install dependencies:

```bash
npm install
```

Ensure `.env-frontend` or `.env` contains:

```env
VITE_BACKEND_URL=http://localhost:9080
```

Start the development server:

```bash
npm run dev
```

#### Step 3: Open the Application

Visit:

```text
http://localhost:5176
```

Select a programming language, write or paste your code, and click **Visualize** to see the execution and memory state step by step.

---

### 🩺 Troubleshooting

| Problem | Fix |
| --- | --- |
| `concurrently: not found` | Run `npm install` in the project root (not inside `frontend/`). |
| `vite: not found` / frontend fails to start | Run `npm install --prefix frontend`. |
| `mvn: command not found` | Install Maven and make sure it's on your `PATH`. |
| Port `9080` or `5176` already in use | Stop the process using it, or change the port in the backend config / Vite config. |
| A language shows as unavailable | Install that language's toolchain (see optional dependencies) and check `/api/health`. |

---

## 🔌 API Endpoints

| Method | Endpoint | Description |
| --- | --- | --- |
| GET | `/api/health` | Checks backend and runtime availability |
| POST | `/api/execute` | Executes code and returns a structured execution trace |

---

## 🎯 Use Cases

Code-D-Buggy can be useful for:

- Students learning data structures and algorithms.
- Understanding stack and heap memory.
- Visualizing pointers and references.
- Debugging complex programs.
- Understanding recursion and function calls.
- Learning how different programming languages manage memory.
- Teaching programming concepts interactively.

---

## 🔮 Future Improvements

Potential areas for further development:

- More advanced memory inspection.
- Additional language support.
- Improved visualization for complex data structures.
- Execution trace export and replay.
- Enhanced debugging and watch-expression support.
- More configurable sandbox profiles.

---

## 🤝 Contributing

Contributions, bug reports, and feature suggestions are welcome!

1. Fork the repository.
2. Create a new feature branch.
3. Make your changes.
4. Test your implementation.
5. Submit a pull request.

---

## 📜 License

This project is licensed under the terms of the [LICENSE](./LICENSE) file included in this repository.
