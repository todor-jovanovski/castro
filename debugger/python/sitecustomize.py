# Castro's hook in the Python processes of runs and of commands under the debugger (docs/phase-4-plan.md's step 6).
# The run wrapper and the debug tool put its folder first on PYTHONPATH, so Python imports it as it starts, and it
# meets Castro's editor server through files named by the process's id in a folder only you can open, CASTRO_DEBUG_DIR:
#   - in a run, it lets the debugger attach later: on SIGINFO, it reads <pid>.request, which names debugpy's folder,
#     starts debugpy listening on a free port, and writes the port into <pid>.listening;
#   - in a command under the debugger, where CASTRO_DEBUG_WAIT is set, the process writes <pid>.waiting, takes the
#     request once the editor server answers, and waits until the debugger attached, so probes set before the command
#     started apply from its start, as .NET's test hosts wait.
# Then it imports the sitecustomize it hides, if another is on sys.path.
# It never stops a process from running: whatever goes wrong, the process goes on without the debugger. Its syntax is
# Python 2's too, so an old interpreter that finds it on PYTHONPATH runs on without an error.
import os
import sys

_FOLDER = os.environ.get("CASTRO_DEBUG_DIR")
# How long a process waits for the editor server's answer, and then for the debugger to attach, before it runs on
# without the debugger.
_WAIT_SECONDS = 60
# Programs that manage Python's packages and environments, which run the command's Python rather than being what the
# agent debugs.
_TOOLS = (
    "pip",
    "pipx",
    "poetry",
    "pdm",
    "hatch",
    "tox",
    "nox",
    "pipenv",
    "virtualenv",
    "venv",
    "ensurepip",
    "conda",
    "mamba",
    "pre-commit",
    "pre_commit",
    "build",
    "twine",
    "debugpy",
)
# The process debugpy listens in, and its port: a process forked from it shares its debugpy, which serves the parent.
_listening = []


def _trusted(folder):
    """Whether the folder is this user's own, which no one else can write a request into."""
    try:
        status = os.stat(folder)
    except OSError:
        return False
    return status.st_uid == os.getuid() and status.st_mode & 0o077 == 0


def _path(name):
    return os.path.join(_FOLDER, "%d.%s" % (os.getpid(), name))


def _write(name, value):
    import json

    temporary = _path(name + ".tmp")
    with open(temporary, "w") as file:
        json.dump(value, file)
    os.rename(temporary, _path(name))


def _take_request():
    import json

    path = _path("request")
    try:
        with open(path) as file:
            request = json.load(file)
    except (IOError, OSError, ValueError):
        return None
    try:
        os.remove(path)
    except OSError:
        pass
    return request


def _without_hook(env):
    """The environment debugpy's adapter runs in: this one, without the hook, so the adapter neither waits for a debugger
    nor answers one."""
    here = os.path.dirname(os.path.abspath(__file__))
    clean = dict(env)
    clean.pop("CASTRO_DEBUG_WAIT", None)
    clean.pop("CASTRO_DEBUG_DIR", None)
    paths = [entry for entry in clean.get("PYTHONPATH", "").split(os.pathsep) if entry and os.path.abspath(entry) != here]
    if paths:
        clean["PYTHONPATH"] = os.pathsep.join(paths)
    else:
        clean.pop("PYTHONPATH", None)
    return clean


def _listen(request):
    """Starts debugpy listening, once, and writes down its port; a process attached to before answers with the same
    port, where its debugpy still listens."""
    if _listening and _listening[0][0] != os.getpid():
        raise RuntimeError("this process was forked from one the debugger is attached to, whose debugpy it shares")
    if not _listening:
        if sys.version_info < (3, 10):
            raise RuntimeError("debugpy needs Python 3.10 or later, and this is Python %d.%d" % sys.version_info[:2])
        folder = request.get("debugpy")
        if folder and folder not in sys.path:
            sys.path.insert(0, folder)
        # Its warning that breakpoints in the standard library's frozen modules may be missed would go into the app's
        # output.
        os.environ.setdefault("PYDEVD_DISABLE_FILE_VALIDATION", "1")
        import debugpy

        # Each Python process the command starts waits for the debugger itself, so debugpy follows none of them.
        debugpy.configure(subProcess=False, pythonEnv=_without_hook(os.environ))
        _listening.append((os.getpid(), debugpy.listen(("127.0.0.1", 0))[1]))
    _write("listening", {"port": _listening[0][1]})


def _answer(request):
    try:
        _listen(request)
        return True
    except Exception as error:
        try:
            _write("listening", {"error": str(error) or error.__class__.__name__})
        except Exception:
            pass
        return False


def _on_signal(signum, frame):
    if not _trusted(_FOLDER):
        return
    request = _take_request()
    if request is not None:
        _answer(request)


def _worker(argv):
    """Whether code given with -c is a worker that runs the app's code: multiprocessing's spawned process, as uvicorn's
    --reload and --workers run the server in, or execnet's, as pytest-xdist runs tests in."""
    return "--multiprocessing-fork" in argv or any("exec(eval(sys.stdin.readline()))" in arg for arg in argv)


def _tool(argv):
    """Whether the process is a tool that manages Python's packages or environments, or runs code given on its command
    line, as tools do to ask an interpreter about itself, but for the workers multiprocessing and pytest-xdist start
    that way."""
    args = list(argv[1:])
    while args:
        arg = args.pop(0)
        if arg == "-c":
            return not _worker(argv)
        if arg == "-m":
            return bool(args) and args[0].split(".")[0] in _TOOLS
        if arg in ("-W", "-X"):
            args = args[1:]
        elif not arg.startswith("-"):
            name = os.path.basename(arg)
            for tool in _TOOLS:
                if name == tool or (name.startswith(tool) and name[len(tool) :].replace(".", "").isdigit()):
                    return True
            return False
    return False


def _wait():
    """Waits for the debugger, as a process of a command under it."""
    import time

    if _tool(getattr(sys, "orig_argv", sys.argv)):
        return
    if sys.version_info < (3, 10):
        _write(
            "waiting",
            {"kind": "python", "error": "debugpy needs Python 3.10 or later, and this is Python %d.%d" % sys.version_info[:2]},
        )
        return
    _write("waiting", {"kind": "python"})
    deadline = time.time() + _WAIT_SECONDS
    request = _take_request()
    while request is None and time.time() < deadline:
        time.sleep(0.05)
        request = _take_request()
    if request is None:
        sys.stderr.write("[castro] The debugger did not answer within %d s, so this process runs without it.\n" % _WAIT_SECONDS)
        return
    if request.get("error"):
        sys.stderr.write("[castro] The debugger cannot attach, so this process runs without it: %s.\n" % request["error"])
        return
    if not _answer(request):
        return
    import threading

    import debugpy

    waiting = threading.Thread(target=debugpy.wait_for_client)
    waiting.daemon = True
    waiting.start()
    waiting.join(_WAIT_SECONDS)
    if waiting.is_alive():
        debugpy.wait_for_client.cancel()
        sys.stderr.write("[castro] The debugger did not attach within %d s, so this process runs without it.\n" % _WAIT_SECONDS)


def _hook():
    if not _FOLDER:
        return
    if os.environ.get("CASTRO_DEBUG_WAIT") == "1":
        if _trusted(_FOLDER):
            _wait()
        return
    import signal

    if hasattr(signal, "SIGINFO"):
        try:
            signal.signal(signal.SIGINFO, _on_signal)
        except ValueError:
            # Not the main thread, as in an interpreter embedded in another program.
            pass


def _chain():
    """Imports the sitecustomize this one hides, from the rest of sys.path."""
    here = os.path.dirname(os.path.abspath(__file__))
    rest = [entry for entry in sys.path if os.path.abspath(entry or os.curdir) != here]
    try:
        import importlib.machinery
        import importlib.util
    except ImportError:
        return
    spec = importlib.machinery.PathFinder.find_spec("sitecustomize", rest)
    if spec is None or spec.loader is None:
        return
    module = importlib.util.module_from_spec(spec)
    sys.modules["sitecustomize"] = module
    spec.loader.exec_module(module)


try:
    _hook()
except Exception:
    pass
_chain()
