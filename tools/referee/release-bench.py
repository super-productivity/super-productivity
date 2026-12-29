"""Makes the hook fit a released version, which has no bench and lacks a few services.
python3 release-bench.py <checkout> <checkout of A, for bench.ts>
Only the hook and its two lines in main.ts are added; no code of the app is changed."""
import re, sys, os, shutil
root, a = sys.argv[1:3]
here = os.path.dirname(os.path.abspath(__file__))
out = f'{root}/src/app/field-sync/bench'
os.makedirs(out, exist_ok=True)
shutil.copy(f'{here}/bench.providers.ts', out)

hook = open(f'{here}/app-hook.ts').read()
task = 'src/app/features/tasks/task.service.ts'
service = open(f'{root}/{task}').read()
for cls, path in re.findall(r"import \{ (\w+) \} from '\.\./\.\./([^']+)';", hook):
    if os.path.exists(f'{root}/src/app/{path}.ts'):
        continue
    hook = re.sub(rf"import \{{ {cls} \}} from [^\n]+\n", '', hook)
    # Before these were split off, the task service had their methods.
    hook = hook.replace(f': {cls},', ': null,' if cls == 'LocalRestApiRouterService' else ': TaskService,')
    print('instead of', cls, ':', 'nothing' if 'LocalRest' in cls else 'TaskService')
if ' updateNotes(' not in service:
    hook = hook.replace('    return this._injector.get(SERVICES[name] as never);', '''    const service = this._injector.get(SERVICES[name] as never) as Record<string, unknown>;
    if (name === 'task' && !service['updateNotes'])
      service['updateNotes'] = (t: { id: string }, notes: string) =>
        this._injector.get(TaskService).update(t.id, { notes });
    return service;''')
    print('updateNotes is an update here')
open(f'{out}/referee.ts', 'w').write(hook)

bench = open(f'{a}/src/app/field-sync/bench/bench.ts').read()
cut = lambda s, start, end: s[:s.index(start)] + s[s.index(end):]
bench = re.sub(r"import \{[^}]*\} from '[^']*sync-fuzz/[^']*';\n", '', bench)
bench = re.sub(r"import \{[^}]*\} from '(\.\./\.\./util/automatic-action|\.\./is-field[^']*|\.\./field-sync-eng[^']*)';\n", '', bench)
bench = cut(bench, '/** What a device has in memory', '/**\n * Plays the scripted')
bench = bench.replace("  private _player!: Player;\n  private _dayStart = 0;\n  private _isAutomatic = false;\n", '')
bench = cut(bench, '  makeDay(seed', '  async init(')
start = bench.index('  async init('); end = bench.index('  flush(): Promise')
bench = bench[:start] + '''  async init(_options: unknown): Promise<void> {
    await firstValueFrom(
      this._get(DataInitStateService).isAllDataLoadedInitially$.pipe(filter(Boolean)),
    );
  }

''' + bench[end:]
bench = cut(bench, '  async setUp()', '  // --------------------------------------------------------------- a lot of tasks')
bench = bench[:bench.index('  async seen(')].rstrip() + '\n}\n'
open(f'{out}/bench.ts', 'w').write(bench)

main = open(f'{root}/src/main.ts').read()
if 'BENCH_PROVIDERS' not in main:
    main = main.replace("import { META_REDUCERS }", "import { BENCH_PROVIDERS } from './app/field-sync/bench/bench.providers';\nimport { META_REDUCERS }", 1)
    main = main.replace('    PLUGIN_INITIALIZER_PROVIDER,\n', '    PLUGIN_INITIALIZER_PROVIDER,\n    ...BENCH_PROVIDERS,\n', 1)
    open(f'{root}/src/main.ts', 'w').write(main)
