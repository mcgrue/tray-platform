// Isolated VS Code development profile only. The extension owns the child,
// its original stdio stream and all server requests (including approvals).
using System.Collections.Concurrent;
using System.Diagnostics;
using System.IO.Pipes;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

record Pilot(string Executable, string Home, string Project, string Pipe);
record Session(string? Model, string? Provider, string? Effort, string? Turn, string State, string[]? Flags = null);
class Relay {
    readonly Pilot config;
    readonly Process server;
    readonly string owner = Guid.NewGuid().ToString("N");
    readonly ConcurrentDictionary<string,Session> sessions = new();
    readonly ConcurrentDictionary<string,TaskCompletionSource<JsonObject>> pending = new();
    readonly SemaphoreSlim writing = new(1);
    static readonly UTF8Encoding utf8 = new(false);
    Relay(Pilot config, Process server) { this.config = config; this.server = server; }

    static bool Same(string? a, string b) => a != null && Path.IsPathFullyQualified(a) &&
        String.Equals(Path.TrimEndingDirectorySeparator(Path.GetFullPath(a)).Replace(@"\\?\", ""),
            Path.TrimEndingDirectorySeparator(Path.GetFullPath(b)).Replace(@"\\?\", ""), StringComparison.OrdinalIgnoreCase);

    public static async Task<int> Main(string[] args) {
        var cfg = JsonSerializer.Deserialize<Pilot>(File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "pilot.json")))!;
        if (!OperatingSystem.IsWindows() || !Regex.IsMatch(cfg.Pipe, "^tray-codex-pilot-[0-9a-f]{32}$") ||
            !Same(Environment.GetEnvironmentVariable("CODEX_HOME"), cfg.Home) ||
            Same(cfg.Home, Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".codex")) ||
            !Directory.Exists(cfg.Project) || !Path.IsPathFullyQualified(cfg.Executable)) return 2;
        bool stdio = args.Contains("app-server") && !args.Contains("--help") && !args.Contains("generate-ts") &&
            !args.Contains("generate-json-schema") && !args.Any(x => x.StartsWith("--listen"));
        var start = new ProcessStartInfo(cfg.Executable) {
            UseShellExecute = false, CreateNoWindow = true, RedirectStandardInput = stdio, RedirectStandardOutput = stdio
        };
        foreach (var arg in args) start.ArgumentList.Add(arg);
        if (stdio) { start.StandardInputEncoding = utf8; start.StandardOutputEncoding = utf8; }
        using var child = Process.Start(start)!;
        if (stdio) {
            Console.InputEncoding = Console.OutputEncoding = utf8;
            var relay = new Relay(cfg, child);
            _ = relay.Accept();
            _ = relay.PumpEditor();
            await relay.PumpServer();
        }
        await child.WaitForExitAsync();
        return child.ExitCode;
    }
    async Task Write(string line) {
        await writing.WaitAsync();
        try { await server.StandardInput.WriteLineAsync(line); await server.StandardInput.FlushAsync(); }
        finally { writing.Release(); }
    }
    async Task PumpEditor() {
        try { while (await Console.In.ReadLineAsync() is string line) await Write(line); }
        finally { server.StandardInput.Close(); }
    }
    async Task PumpServer() {
        while (await server.StandardOutput.ReadLineAsync() is string line) {
            try {
                var message = JsonNode.Parse(line)!.AsObject();
                if (message["method"] == null && message["id"]?.ToString() is string key && key.StartsWith(owner + ":")) {
                    if (pending.TryRemove(key, out var waiter)) waiter.TrySetResult(message);
                    continue; // Includes late responses to timed-out pilot requests.
                }
                Observe(message);
            } catch (Exception) { /* Preserve unknown future protocol frames for the editor. */ }
            await Console.Out.WriteLineAsync(line);
            await Console.Out.FlushAsync();
        }
    }

    void Observe(JsonObject message) {
        var method = message["method"]?.ToString();
        var p = message["params"];
        if (method == "thread/started" && p?["thread"] is JsonObject thread &&
            thread["id"]?.ToString() is string id && Guid.TryParse(id, out _) &&
            Same(thread["cwd"]?.ToString(), config.Project) && thread["ephemeral"]?.GetValue<bool>() == false &&
            thread["path"]?.ToString() is string file &&
            Path.GetFullPath(file).StartsWith(Path.Combine(config.Home, "sessions") + Path.DirectorySeparatorChar,
                StringComparison.OrdinalIgnoreCase) &&
            Path.GetFileName(file).Contains(id) &&
            (thread["environments"] is not JsonArray envs || envs.All(e => e?["environmentId"]?.ToString() == "local"))) {
            sessions[id] = new(thread["model"]?.ToString(), thread["modelProvider"]?.ToString(),
                thread["reasoningEffort"]?.ToString(), null, thread["status"]?["type"]?.ToString() ?? "unknown");
        }
        if (p?["threadId"]?.ToString() is not string threadId || !sessions.TryGetValue(threadId, out var state)) return;
        if (method is "thread/closed" or "thread/archived" or "thread/deleted") sessions.TryRemove(threadId, out _);
        if (method == "turn/started") sessions[threadId] = state with { Turn = p["turn"]?["id"]?.ToString(), State = "active" };
        if (method == "turn/completed" && p["turn"]?["id"]?.ToString() == state.Turn)
            sessions[threadId] = state with { Turn = null, State = "idle", Flags = null };
        if (method == "thread/status/changed") {
            var status = p["status"];
            var kind = status?["type"]?.ToString();
            if (kind == "notLoaded") sessions.TryRemove(threadId, out _);
            else sessions[threadId] = state with { State = kind ?? "unknown", Turn = kind == "idle" ? null : state.Turn,
                Flags = kind == "active" ? status?["activeFlags"]?.Deserialize<string[]>() : null };
        }
    }

    async Task<JsonObject> Rpc(string method, JsonObject parameters) {
        var id = owner + ":" + Guid.NewGuid().ToString("N");
        var response = new TaskCompletionSource<JsonObject>(TaskCreationOptions.RunContinuationsAsynchronously);
        pending[id] = response;
        try {
            await Write(JsonSerializer.Serialize(new { id, method, @params = parameters }));
            return await response.Task.WaitAsync(TimeSpan.FromSeconds(12));
        } finally { pending.TryRemove(id, out _); }
    }

    // A broken or absent Tray connection cannot stop either stdio pump.
    async Task Accept() {
        try {
            while (true) {
                var pipe = new NamedPipeServerStream(config.Pipe, PipeDirection.InOut, 32, PipeTransmissionMode.Byte,
                    PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
                try { await pipe.WaitForConnectionAsync(); }
                catch { pipe.Dispose(); throw; }
                _ = Client(pipe);
            }
        } catch (IOException) { Console.Error.WriteLine("Tray pilot pipe unavailable."); }
    }
    async Task Client(NamedPipeServerStream pipe) {
        using (pipe) try {
            var header = new byte[4];
            var client = Guid.NewGuid().ToString("N");
            while (true) {
                using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(30));
                await pipe.ReadExactlyAsync(header, deadline.Token);
                int n = BitConverter.ToInt32(header);
                if (n <= 0 || n > 1024 * 1024) return;
                var bytes = new byte[n];
                await pipe.ReadExactlyAsync(bytes, deadline.Token);
                var request = JsonNode.Parse(bytes)!.AsObject();
                var answer = await Handle(request, client);
                if (answer == null) continue;
                var payload = JsonSerializer.SerializeToUtf8Bytes(answer);
                await pipe.WriteAsync(BitConverter.GetBytes(payload.Length), deadline.Token);
                await pipe.WriteAsync(payload, deadline.Token);
            }
        } catch (Exception) { /* Truncated, timed-out and disconnected clients are isolated. */ }
    }
    async Task<object?> Handle(JsonObject request, string client) {
        var method = request["method"]!.GetValue<string>();
        var p = request["params"]!.AsObject();
        var id = p["conversationId"]?.ToString() ?? "";
        var version = request["version"]!.GetValue<int>();
        object Reply(object? result, string? error = null) => new { type = "response", method,
            requestId = request["requestId"], resultType = error == null ? "success" : "error",
            handledByClientId = owner, result, error };
        if (method == "initialize" && version == 0 && p["clientType"]?.ToString() == "tray-platform")
            return Reply(new { clientId = client });
        if (request["sourceClientId"]?.ToString() != client || !sessions.TryGetValue(id, out var state))
            return Reply(null, "Open this thread in the pilot window.");
        if (method == "thread-owner-discovery" && version == 1 && p["hostId"]?.ToString() == "local") return Reply(new {});
        if (method == "thread-stream-following-changed" && version == 1 && p["hostId"]?.ToString() == "local") {
            if (p["following"]?.GetValue<bool>() != true) return null;
            var status = new { type = state.State, activeFlags = state.Flags ?? Array.Empty<string>() };
            return new { type = "broadcast", sourceClientId = owner, version = 11, method = "thread-stream-state-changed",
                @params = new { hostId = "local", conversationId = id, change = new { type = "snapshot",
                    conversationState = new { id, hostId = "local", threadRuntimeStatus = status } } } };
        }
        if (request["targetClientId"]?.ToString() != owner) return Reply(null, "Wrong Codex owner.");
        if (method == "thread-follower-read-model-settings" && version == 1) {
            var read = await Rpc("thread/read", new JsonObject { ["threadId"] = id, ["includeTurns"] = false });
            var t = read["result"]?["thread"];
            if (t?["id"]?.ToString() != id || !Same(t["cwd"]?.ToString(), config.Project)) return Reply(null, "Settings unavailable.");
            return Reply(new { settings = new { model = t["model"]?.ToString() ?? state.Model,
                modelProvider = t["modelProvider"]?.ToString() ?? state.Provider, reasoningEffort = t["reasoningEffort"]?.ToString() } });
        }

        bool steer = method == "thread-follower-steer-turn" && version == 1;
        if (!steer && (method != "thread-follower-start-turn" || version != 2)) return Reply(null, "Unsupported pilot request.");
        if (steer && state.State == "idle" && state.Turn == null)
            return Reply(null, "Cannot steer conversation " + id + " because its active turn already ended");
        if (steer && state.Turn == null) return Reply(null, "Cannot verify active turn.");
        if (!steer && (state.State != "idle" || state.Turn != null)) return Reply(null, "Active turn or unknown state.");
        var body = steer ? p : p["turnStart"]?["request"]?.AsObject();
        if (body == null || (!steer && body["threadId"]?.ToString() != id) ||
            body["input"] is not JsonArray input || input.Count == 0 ||
            input.Any(i => i?["type"]?.ToString() is not ("text" or "localImage"))) return Reply(null, "Invalid turn input.");
        var args = new JsonObject { ["threadId"] = id, ["input"] = input.DeepClone(),
            ["clientUserMessageId"] = body["clientUserMessageId"]?.DeepClone() };
        if (steer) args["expectedTurnId"] = state.Turn;
        else foreach (var field in new[] { "model", "effort", "collaborationMode" })
            if (body[field] != null) args[field] = body[field]!.DeepClone();
        var response = await Rpc(steer ? "turn/steer" : "turn/start", args);
        if (response["error"] != null) return Reply(null, "Codex rejected the pilot turn. Check the editor.");
        return Reply(new { result = response["result"] });
    }
}
