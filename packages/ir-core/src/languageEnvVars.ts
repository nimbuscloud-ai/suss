/**
 * The variables that a language reads itself when a program in it runs,
 * such as `NODE_OPTIONS`. No project code reads them, so without these
 * lists a template that sets one would be told that nothing reads it.
 *
 * Each list comes from the language's own documentation, and leaves out
 * the variables that only a build reads, such as `GOARCH`.
 */

/** From https://nodejs.org/api/cli.html#environment-variables. */
const NODE: readonly string[] = [
  "FORCE_COLOR",
  "NODE_COMPILE_CACHE",
  "NODE_COMPILE_CACHE_PORTABLE",
  "NODE_COMPILE_CACHE_READONLY",
  "NODE_DEBUG",
  "NODE_DEBUG_NATIVE",
  "NODE_DISABLE_COLORS",
  "NODE_DISABLE_COMPILE_CACHE",
  "NODE_EXTRA_CA_CERTS",
  "NODE_ICU_DATA",
  "NODE_NO_WARNINGS",
  "NODE_OPTIONS",
  "NODE_PATH",
  "NODE_PENDING_DEPRECATION",
  "NODE_PENDING_PIPE_INSTANCES",
  "NODE_PRESERVE_SYMLINKS",
  "NODE_REDIRECT_WARNINGS",
  "NODE_REPL_EXTERNAL_MODULE",
  "NODE_REPL_HISTORY",
  "NODE_SKIP_PLATFORM_CHECK",
  "NODE_TEST_CONTEXT",
  "NODE_TLS_REJECT_UNAUTHORIZED",
  "NODE_USE_ENV_PROXY",
  "NODE_USE_SYSTEM_CA",
  "NODE_V8_COVERAGE",
  "NO_COLOR",
  "OPENSSL_CONF",
  "SSL_CERT_DIR",
  "SSL_CERT_FILE",
  "TZ",
  "UV_THREADPOOL_SIZE",
];

/**
 * From https://docs.python.org/3/using/cmdline.html#environment-variables,
 * and `TZ` from https://docs.python.org/3/library/time.html#time.tzset.
 */
const PYTHON: readonly string[] = [
  "PYTHONASYNCIODEBUG",
  "PYTHONBREAKPOINT",
  "PYTHONCASEOK",
  "PYTHONCOERCECLOCALE",
  "PYTHONDEBUG",
  "PYTHONDEVMODE",
  "PYTHONDONTWRITEBYTECODE",
  "PYTHONDUMPREFS",
  "PYTHONDUMPREFSFILE",
  "PYTHONEXECUTABLE",
  "PYTHONFAULTHANDLER",
  "PYTHONHASHSEED",
  "PYTHONHOME",
  "PYTHONINSPECT",
  "PYTHONINTMAXSTRDIGITS",
  "PYTHONIOENCODING",
  "PYTHONLEGACYWINDOWSFSENCODING",
  "PYTHONLEGACYWINDOWSSTDIO",
  "PYTHONMALLOC",
  "PYTHONMALLOCSTATS",
  "PYTHONNODEBUGRANGES",
  "PYTHONNOUSERSITE",
  "PYTHONOPTIMIZE",
  "PYTHONPATH",
  "PYTHONPERFSUPPORT",
  "PYTHONPLATLIBDIR",
  "PYTHONPROFILEIMPORTTIME",
  "PYTHONPYCACHEPREFIX",
  "PYTHONSAFEPATH",
  "PYTHONSTARTUP",
  "PYTHONTRACEMALLOC",
  "PYTHONUNBUFFERED",
  "PYTHONUSERBASE",
  "PYTHONUTF8",
  "PYTHONVERBOSE",
  "PYTHONWARNDEFAULTENCODING",
  "PYTHONWARNINGS",
  "PYTHON_BASIC_COMPLETER",
  "PYTHON_BASIC_REPL",
  "PYTHON_COLORS",
  "PYTHON_CONTEXT_AWARE_WARNINGS",
  "PYTHON_CPU_COUNT",
  "PYTHON_DISABLE_REMOTE_DEBUG",
  "PYTHON_FROZEN_MODULES",
  "PYTHON_GIL",
  "PYTHON_HISTORY",
  "PYTHON_JIT",
  "PYTHON_LAZY_IMPORTS",
  "PYTHON_PATHCONFIG_WARNINGS",
  "PYTHON_PERF_JIT_SUPPORT",
  "PYTHON_PRESITE",
  "PYTHON_PYMALLOC_HUGEPAGES",
  "PYTHON_THREAD_INHERIT_CONTEXT",
  "PYTHON_TLBC",
  "TZ",
];

/**
 * From https://github.com/ruby/ruby/blob/master/man/ruby.1 and the same
 * page of Ruby 3.2 and 3.4, because the heap settings have other names
 * there. The rest come from other pages:
 *
 *   RUBY_YJIT_ENABLE: https://docs.ruby-lang.org/en/master/jit/yjit_md.html
 *   TZ:               https://docs.ruby-lang.org/en/master/Time.html
 *   GEM_HOME, GEM_PATH and RUBYGEMS_HOST: `gem help environment`
 */
const RUBY: readonly string[] = [
  "GEM_HOME",
  "GEM_PATH",
  "RUBYGEMS_HOST",
  "RUBYLIB",
  "RUBYOPT",
  "RUBYPATH",
  "RUBYSHELL",
  "RUBY_BOX",
  "RUBY_CRASH_REPORT",
  "RUBY_FIBER_MACHINE_STACK_SIZE",
  "RUBY_FIBER_VM_STACK_SIZE",
  "RUBY_FREE_AT_EXIT",
  "RUBY_GC_HEAP_FREE_SLOTS",
  "RUBY_GC_HEAP_FREE_SLOTS_GOAL_RATIO",
  "RUBY_GC_HEAP_FREE_SLOTS_MAX_RATIO",
  "RUBY_GC_HEAP_FREE_SLOTS_MIN_RATIO",
  "RUBY_GC_HEAP_GROWTH_FACTOR",
  "RUBY_GC_HEAP_GROWTH_MAX_BYTES",
  "RUBY_GC_HEAP_GROWTH_MAX_SLOTS",
  "RUBY_GC_HEAP_INIT_BYTES",
  "RUBY_GC_HEAP_INIT_SLOTS",
  "RUBY_GC_HEAP_OLDOBJECT_LIMIT_FACTOR",
  "RUBY_GC_HEAP_REMEMBERED_WB_UNPROTECTED_OBJECTS_LIMIT_RATIO",
  "RUBY_GC_MALLOC_LIMIT",
  "RUBY_GC_MALLOC_LIMIT_GROWTH_FACTOR",
  "RUBY_GC_MALLOC_LIMIT_MAX",
  "RUBY_GC_OLDMALLOC_LIMIT",
  "RUBY_GC_OLDMALLOC_LIMIT_GROWTH_FACTOR",
  "RUBY_GC_OLDMALLOC_LIMIT_MAX",
  "RUBY_GC_RACTOR_HEAP_INIT_BYTES",
  "RUBY_IO_BUFFER_DEFAULT_SIZE",
  "RUBY_MAX_CPU",
  "RUBY_MN_THREADS",
  "RUBY_PAGER",
  "RUBY_SHAPE_REDBLACK_CACHE",
  "RUBY_SHARED_FIBER_POOL_FREE_STACKS",
  "RUBY_SHARED_FIBER_POOL_MAXIMUM_COUNT",
  "RUBY_SHARED_FIBER_POOL_MINIMUM_COUNT",
  "RUBY_TCP_NO_FAST_FALLBACK",
  "RUBY_THREAD_MACHINE_STACK_SIZE",
  "RUBY_THREAD_TIMESLICE",
  "RUBY_THREAD_VM_STACK_SIZE",
  "RUBY_YJIT_ENABLE",
  "TZ",
];

/**
 * From https://pkg.go.dev/runtime#hdr-Environment_Variables, and `TZ`
 * from https://pkg.go.dev/time#Local.
 */
const GO: readonly string[] = [
  "GODEBUG",
  "GOGC",
  "GOMAXPROCS",
  "GOMEMLIMIT",
  "GORACE",
  "GOTRACEBACK",
  "TZ",
];

/**
 * From https://doc.rust-lang.org/std/backtrace/index.html#environment-variables
 * and https://doc.rust-lang.org/std/thread/index.html#stack-size.
 */
const RUST: readonly string[] = [
  "RUST_BACKTRACE",
  "RUST_LIB_BACKTRACE",
  "RUST_MIN_STACK",
];

/** What each language reads, by the ending of the files it runs. */
export const LANGUAGE_READ_ENV_VARS: Readonly<
  Record<string, readonly string[]>
> = {
  ".ts": NODE,
  ".tsx": NODE,
  ".mts": NODE,
  ".cts": NODE,
  ".js": NODE,
  ".jsx": NODE,
  ".mjs": NODE,
  ".cjs": NODE,
  ".py": PYTHON,
  ".rb": RUBY,
  ".go": GO,
  ".rs": RUST,
};
