// Attaches to a running app's Mono debugger agent in deferred mode, through adb forward, with .NET Meteor 6's
// debugger libraries; sets a breakpoint, reads the stack and the locals at each hit, continues, and detaches,
// leaving the app running. With --quiet it prints only numbers, and --diagnose adds, in numbers, why a breakpoint
// does or does not bind; --verbose prints the debugger's own log.
//
//   dotnet AttachClient.dll <port> <source file> <line> [--hits 5] [--expression <expr>] [--quiet] [--diagnose]
using System.Diagnostics;
using System.Net;
using Mono.Debugging.Client;
using Mono.Debugging.Soft;

var port = int.Parse(args[0]);
var file = args[1];
var line = int.Parse(args[2]);
var quiet = args.Contains("--quiet");
var hits = Option("--hits") is { } h ? int.Parse(h) : 5;
var expression = Option("--expression");

void Say(string text) { if (!quiet) Console.WriteLine(text); }
void Number(string name, object value) => Console.WriteLine($"{name} {value}");

var verbose = args.Contains("--verbose");
var session = new Session(verbose, diagnose: args.Contains("--diagnose"));
var ready = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
var stops = new BlockingQueue<TargetEventArgs>();
session.TargetReady += (_, _) => ready.TrySetResult();
session.TargetHitBreakpoint += (_, e) => stops.Add(e);
// Mono.Debugging reports a detach as the target's exit.
session.TargetExited += (_, _) => Say("detached or exited");
// The agent names threads it has no object for in the thread start events it replays on attach; those fail and are
// left out.
session.ExceptionHandler = ex => { Say(verbose ? $"debugger exception: {ex}" : $"debugger exception: {ex.Message}"); return true; };
session.LogWriter = (_, message) => { if (verbose) Console.Error.WriteLine($"[log] {message.Trim()}"); };
session.OutputWriter = (_, message) => { };
session.DebugWriter = (_, _, message) => { if (verbose) Console.Error.WriteLine($"[debug] {message.Trim()}"); };
if (verbose) {
	DebuggerLoggingService.CustomLogger = new StderrLogger();
	session.TargetEvent += (_, e) => Console.Error.WriteLine($"[event] {e.Type}");
	session.TargetStarted += (_, _) => Console.Error.WriteLine("[started]");
	_ = Task.Run(async () => { for (var i = 0; i < 10; i++) { await Task.Delay(2000); Console.Error.WriteLine($"[state] connected={session.IsConnected} running={session.IsRunning} exited={session.HasExited}"); } });
}

var options = new DebuggerSessionOptions {
	EvaluationOptions = EvaluationOptions.DefaultOptions,
	ProjectAssembliesOnly = false,
};
var breakpoint = session.Breakpoints.Add(file, line);

var clock = Stopwatch.StartNew();
var connect = new SoftDebuggerConnectArgs("app", IPAddress.Loopback, port) { MaxConnectionAttempts = 10, TimeBetweenConnectionAttempts = 500 };
session.Run(new SoftDebuggerStartInfo(connect), options);
if (await Task.WhenAny(ready.Task, Task.Delay(30_000)) != ready.Task) throw new TimeoutException("not attached in 30 s");
Number("attach_ms", clock.ElapsedMilliseconds);
await Task.Delay(1000);
Number("breakpoint_bound", session.GetBreakEventStatus(breakpoint) == BreakEventStatus.Bound ? 1 : 0);
if (args.Contains("--diagnose")) Diagnose(session, file, line);

var cycles = new List<long>();
var gaps = new List<long>();
var lastContinue = clock.ElapsedMilliseconds;
for (var hit = 1; hit <= hits; hit++) {
	var stop = stops.Take(TimeSpan.FromSeconds(60)) ?? throw new TimeoutException("no hit in 60 s");
	var stoppedAt = clock.ElapsedMilliseconds;
	if (hit == 1) Number("first_hit_after_attach_ms", stoppedAt);
	else gaps.Add(stoppedAt - lastContinue);

	var frame = stop.Backtrace.GetFrame(0);
	var locals = frame.GetAllLocals();
	foreach (var local in locals) if (local.IsEvaluating) local.WaitHandle.WaitOne(options.EvaluationOptions.EvaluationTimeout);
	var evaluated = expression is null ? null : frame.GetExpressionValue(expression, options.EvaluationOptions);
	if (evaluated is { IsEvaluating: true }) evaluated.WaitHandle.WaitOne(options.EvaluationOptions.EvaluationTimeout);
	if (hit == 1) {
		Number("frames", stop.Backtrace.FrameCount);
		Number("top_frame_on_line", frame.SourceLocation.Line == line && Path.GetFileName(frame.SourceLocation.FileName) == Path.GetFileName(file) ? 1 : 0);
		Number("locals", locals.Length);
		Number("locals_with_value", locals.Count(l => !l.IsError && !string.IsNullOrEmpty(l.Value)));
		if (expression is not null) Number("expression_evaluated", evaluated is { IsError: false } ? 1 : 0);
		Say($"stopped at {frame.SourceLocation.MethodName} {frame.SourceLocation.FileName}:{frame.SourceLocation.Line}");
		foreach (var local in locals) Say($"  local {local.Name}: {local.TypeName} = {local.Value}");
		if (evaluated is not null) Say($"  {expression} = {evaluated.Value}");
	}
	cycles.Add(clock.ElapsedMilliseconds - stoppedAt);
	lastContinue = clock.ElapsedMilliseconds;
	session.Continue();
}
Number("hits", cycles.Count);
Number("read_cycle_ms_median", cycles.Order().ElementAt(cycles.Count / 2));
if (gaps.Count > 0) Number("continue_to_next_hit_ms_median", gaps.Order().ElementAt(gaps.Count / 2));

// Detach alone: Dispose would end the app, since it sends VM.Exit to a session that has not exited.
session.Breakpoints.Remove(breakpoint);
session.Detach();
for (var waited = 0; session.IsConnected && waited < 5000; waited += 100) await Task.Delay(100);
Number("detached", session.IsConnected ? 0 : 1);
return 0;

// Why a breakpoint does not bind, in numbers: the loaded types the VM has for the file's name, the source paths
// they name, and the methods with a location on the line.
static void Diagnose(SoftDebuggerSession session, string file, int line) {
	var types = session.VirtualMachine.GetTypesForSourceFile(Path.GetFileName(file), true);
	Console.WriteLine($"types_for_file_name {types.Count}");
	var paths = types.SelectMany(t => t.GetSourceFiles(true)).Distinct().ToList();
	Console.WriteLine($"source_paths {paths.Count}");
	Console.WriteLine($"source_paths_equal_to_given {paths.Count(p => p == file)}");
	Console.WriteLine($"source_paths_with_given_name {paths.Count(p => Path.GetFileName(p) == Path.GetFileName(file))}");
	Console.WriteLine($"source_paths_rooted {paths.Count(p => p.StartsWith('/'))}");
	var methods = types.SelectMany(t => t.GetMethods()).ToList();
	Console.WriteLine($"methods {methods.Count}");
	Console.WriteLine($"methods_with_line {methods.Count(m => m.Locations.Any(l => l.LineNumber == line))}");
	Console.WriteLine($"lines_known_min_max {methods.SelectMany(m => m.Locations).Select(l => l.LineNumber).DefaultIfEmpty(0).Min()} {methods.SelectMany(m => m.Locations).Select(l => l.LineNumber).DefaultIfEmpty(0).Max()}");
}

string? Option(string name) {
	var index = Array.IndexOf(args, name);
	return index >= 0 && index + 1 < args.Length ? args[index + 1] : null;
}

sealed class Session(bool verbose, bool diagnose) : SoftDebuggerSession {
	protected override bool ShouldRetryConnection(Exception ex, int attemptNumber) {
		if (verbose) Console.Error.WriteLine($"[connect {attemptNumber}] {ex}");
		// The exception's type and the debugger's own frames, which name nothing of the app.
		else if (diagnose) {
			var frames = new StackTrace(ex).GetFrames().Select(f => f.GetMethod()).Where(m => m?.DeclaringType?.Namespace?.StartsWith("Mono.Debugg") == true).Take(4).Select(m => $"{m!.DeclaringType!.Name}.{m.Name}");
			Console.WriteLine($"connect_attempt_failed {attemptNumber} {ex.GetType().Name} at {string.Join(" < ", frames)}");
		}
		return base.ShouldRetryConnection(ex, attemptNumber);
	}
}

sealed class StderrLogger : ICustomLogger {
	public string? GetNewDebuggerLogFilename() => null;
	public void LogAndShowException(string message, Exception ex) => Console.Error.WriteLine($"[mono] {message} {ex}");
	public void LogError(string message, Exception ex) => Console.Error.WriteLine($"[mono] {message} {ex}");
	public void LogMessage(string messageFormat, params object[] args) => Console.Error.WriteLine($"[mono] {(args.Length > 0 ? string.Format(messageFormat, args) : messageFormat)}");
}

sealed class BlockingQueue<T> where T : class {
	readonly System.Collections.Concurrent.BlockingCollection<T> items = new();
	public void Add(T item) => items.Add(item);
	public T? Take(TimeSpan timeout) => items.TryTake(out var item, timeout) ? item : null;
}
