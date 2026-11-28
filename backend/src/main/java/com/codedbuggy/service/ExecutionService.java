package com.codedbuggy.service;

import com.codedbuggy.dto.ExecuteRequest;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.TimeUnit;
import java.util.regex.Pattern;

@Service
public class ExecutionService {
    private static final int HARD_MAX_STEPS = 20000;
    private static final int MAX_CODE_BYTES = 64 * 1024;

    private static final Set<String> ALLOWED_LANGUAGES = Set.of(
            "python", "java", "javascript", "c", "cpp", "csharp", "go", "rust");

    private static final List<Pattern> FORBIDDEN_PATTERNS = List.of(
            Pattern.compile("\\b(ServerSocket|DatagramSocket|HttpServer|AsynchronousServerSocketChannel)\\b"),
            Pattern.compile("\\b(createServer|Deno\\.serve|Bun\\.serve)\\b"),
            Pattern.compile("\\b(TcpListener|UdpClient|HttpListener|WebApplication\\.CreateBuilder)\\b"),
            Pattern.compile("\\b(net\\.Listen|net\\.ListenPacket|http\\.ListenAndServe|http\\.Serve)\\b"),
            Pattern.compile("\\b(TcpListener::bind|UdpSocket::bind|HttpServer::new)\\b"),
            Pattern.compile("\\b(socket|bind|listen|accept|fork|vfork|execve|execl|execlp|popen)\\s*\\("),
            Pattern.compile("\\b(socketserver|http\\.server|uvicorn|gunicorn|flask|fastapi|aiohttp|tornado)\\b"),
            Pattern.compile(
                    "\\b(ProcessBuilder|Runtime\\.getRuntime\\(\\)\\.exec|child_process|subprocess|os\\.system|os\\.spawn)\\b"));

    private final ObjectMapper objectMapper;

    @Value("${codedbuggy.tracers-dir:tracers}")
    private String tracersDir;

    @Value("${codedbuggy.python-bin:python3}")
    private String pythonBin;

    @Value("${codedbuggy.timeout-seconds:50}")
    private int timeoutSeconds;

    public ExecutionService(ObjectMapper objectMapper) {
        this.objectMapper = objectMapper;
    }

    public JsonNode executeTrace(ExecuteRequest req) throws Exception {
        String lang = req.getLanguage() == null ? "python" : req.getLanguage().toLowerCase();
        if (!ALLOWED_LANGUAGES.contains(lang)) {
            throw new IllegalArgumentException("Unsupported language: " + lang);
        }

        String code = req.getCode() == null ? "" : req.getCode();
        if (code.getBytes(StandardCharsets.UTF_8).length > MAX_CODE_BYTES) {
            throw new IllegalArgumentException("Source code exceeds 64 KB limit.");
        }

        for (Pattern p : FORBIDDEN_PATTERNS) {
            if (p.matcher(code).find()) {
                return objectMapper.valueToTree(Map.of(
                        "syntaxError", Map.of(
                                "message",
                                "SecurityError: Network servers, sockets, and subprocess spawning are disabled in the sandbox.",
                                "line", 1,
                                "allErrors",
                                List.of(Map.of("line", 1, "message", "Network servers and subprocesses are blocked."))),
                        "totalSteps", 0,
                        "maxSteps", HARD_MAX_STEPS,
                        "truncatedAtLimit", false,
                        "elapsedMs", 0,
                        "lineExecCounts", Map.of(),
                        "steps", List.of()));
            }
        }

        int safeSteps = Math.max(10,
                Math.min(req.getMaxSteps() > 0 ? req.getMaxSteps() : HARD_MAX_STEPS, HARD_MAX_STEPS));
        String payload = objectMapper.writeValueAsString(Map.of(
                "language", lang,
                "code", code,
                "stdin", req.getStdin() == null ? "" : req.getStdin(),
                "maxSteps", safeSteps));

        Path scriptPath = Paths.get(tracersDir, "run_trace.py").toAbsolutePath();
        ProcessBuilder pb = new ProcessBuilder(pythonBin, scriptPath.toString());
        Process proc = pb.start();

        try (OutputStream os = proc.getOutputStream()) {
            os.write(payload.getBytes(StandardCharsets.UTF_8));
            os.flush();
        }

        ByteArrayOutputStream stdoutBuf = new ByteArrayOutputStream();
        ByteArrayOutputStream stderrBuf = new ByteArrayOutputStream();

        Thread tOut = new Thread(() -> copyQuietly(proc.getInputStream(), stdoutBuf));
        Thread tErr = new Thread(() -> copyQuietly(proc.getErrorStream(), stderrBuf));
        tOut.start();
        tErr.start();

        boolean finished = proc.waitFor(timeoutSeconds, TimeUnit.SECONDS);
        if (!finished) {
            proc.descendants().forEach(ProcessHandle::destroyForcibly);
            proc.destroyForcibly();
            return objectMapper.valueToTree(Map.of(
                    "syntaxError", Map.of(
                            "message",
                            "Compiler/Runtime Startup Timed Out (" + timeoutSeconds
                                    + "s). Check for syntax errors or missing SDK.",
                            "line", 1,
                            "allErrors",
                            List.of(Map.of("line", 1, "message", "Compiler or runtime startup timed out."))),
                    "totalSteps", 0,
                    "maxSteps", safeSteps,
                    "truncatedAtLimit", false,
                    "elapsedMs", 0,
                    "lineExecCounts", Map.of(),
                    "steps", List.of()));
        }
        tOut.join(1000);
        tErr.join(1000);

        String outStr = stdoutBuf.toString(StandardCharsets.UTF_8).trim();
        if (outStr.isEmpty()) {
            String errStr = stderrBuf.toString(StandardCharsets.UTF_8).trim();
            throw new RuntimeException(errStr.isEmpty() ? "Empty tracer response" : errStr);
        }

        // Guard against trailing JSON tokens if a tracer emitted multiple lines
        String lastJsonLine = outStr.lines()
                .map(String::trim)
                .filter(l -> l.startsWith("{") && l.endsWith("}"))
                .reduce((first, second) -> second)
                .orElse(outStr);

        return objectMapper.readTree(lastJsonLine);
    }

    public JsonNode checkHealth() {
        try {
            Path scriptPath = Paths.get(tracersDir, "run_trace.py").toAbsolutePath();
            ProcessBuilder pb = new ProcessBuilder(pythonBin, scriptPath.toString(), "--health");
            Process proc = pb.start();
            ByteArrayOutputStream stdoutBuf = new ByteArrayOutputStream();
            copyQuietly(proc.getInputStream(), stdoutBuf);
            proc.waitFor(5, TimeUnit.SECONDS);
            return objectMapper.readTree(stdoutBuf.toString(StandardCharsets.UTF_8));
        } catch (Exception e) {
            return objectMapper.createObjectNode().put("status", "degraded");
        }
    }

    private void copyQuietly(InputStream in, OutputStream out) {
        try {
            in.transferTo(out);
        } catch (Exception ignored) {
        }
    }
}