"""Runs one script for run_python. Started by BotSailer with: runner.py <job.json>"""
import ast, gc, json, os, re, shutil, subprocess, sys, tempfile, traceback

with open(sys.argv[1], encoding='utf-8') as file:
    job = json.load(file)
folder = os.path.dirname(os.path.abspath(sys.argv[1]))
environment = job['environment'] + '-%d.%d' % sys.version_info[:2]
venv_python = os.path.join(environment, 'Scripts', 'python.exe')


def is_missing(requirement):
    from importlib import metadata
    try:
        metadata.version(re.split(r'[\[<>=!~ ]', requirement)[0])
        return False
    except metadata.PackageNotFoundError:
        return True


# Added packages go into BotSailer's own environment, so the user's Python stays as it is.
if not job.get('inside'):
    missing = [name for name in job['packages'] if is_missing(name)]
    if missing or os.path.exists(venv_python):
        if not os.path.exists(venv_python):
            print('Preparing the Python environment...', flush=True)
            subprocess.run([sys.executable, '-m', 'venv', '--system-site-packages', environment], check=True)
        job['inside'] = True
        with open(sys.argv[1], 'w', encoding='utf-8') as file:
            json.dump(job, file)
        sys.exit(subprocess.call([venv_python, os.path.abspath(__file__), sys.argv[1]]))
missing = [name for name in job['packages'] if is_missing(name)]
if missing:
    print('Installing ' + ', '.join(missing) + '...', flush=True)
    result = subprocess.run(
        [sys.executable, '-m', 'pip', 'install', '--quiet', '--disable-pip-version-check', '--no-input', *missing])
    if result.returncode:
        sys.exit('Could not install the packages. Nothing was run.')

written = {}
hidden = tuple(os.path.normcase(os.path.realpath(p)) + os.sep for p in (sys.prefix, sys.base_prefix, folder))


def note(path):
    path = os.path.realpath(os.fsdecode(path))
    if not os.path.normcase(path).startswith(hidden) and not re.search(r'[\\/](__pycache__|\.?matplotlib|\.cache)[\\/]', path):
        written[path] = True


def audit(event, args):
    if event != 'open' or not isinstance(args[0], (str, bytes)):
        return
    mode, flags = args[1], args[2]
    if any(c in mode for c in 'wax+') if isinstance(mode, str) else isinstance(flags, int) and flags & (os.O_WRONLY | os.O_RDWR):
        note(args[0])


pictures = 0


def save_figures(*_, **__):
    """Send open charts to the chat instead of opening a window."""
    global pictures
    from matplotlib import pyplot
    for number in pyplot.get_fignums():
        if pictures < 4:
            pictures += 1
            pyplot.figure(number).savefig(os.path.join(folder, f'chart-{pictures}.png'), dpi=110, bbox_inches='tight')
    pyplot.close('all')


def html_to_pdf(html, path):
    """Print HTML to a PDF file with the browser that is part of Windows."""
    names = [r'Microsoft\Edge\Application\msedge.exe', r'Google\Chrome\Application\chrome.exe',
             r'BraveSoftware\Brave-Browser\Application\brave.exe']
    roots = [os.environ.get(k, '') for k in ('ProgramFiles(x86)', 'ProgramFiles', 'LOCALAPPDATA')]
    browser = next((f for n in names for r in roots if os.path.exists(f := os.path.join(r, n))), None)
    if not browser:
        raise RuntimeError('html_to_pdf needs Edge, Chrome or Brave.')
    path = os.path.abspath(path)
    work = tempfile.mkdtemp(dir=folder)
    page, pdf = os.path.join(work, 'page.html'), os.path.join(work, 'page.pdf')
    with open(page, 'w', encoding='utf-8') as file:
        # Pictures next to the script keep working, although the page is printed from another folder.
        file.write('<!doctype html><meta charset="utf-8"><base href="file:///' + os.getcwd().replace('\\', '/') + '/">' + html)
    subprocess.run([browser, '--headless', '--disable-gpu', '--no-first-run', '--disable-extensions', '--no-pdf-header-footer',
                    '--user-data-dir=' + os.path.join(work, 'profile'), '--print-to-pdf=' + pdf,
                    'file:///' + page.replace('\\', '/')], timeout=60, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    if not os.path.exists(pdf):
        raise RuntimeError('The browser did not create the PDF.')
    shutil.copyfile(pdf, path)
    note(path)
    return path


# matplotlib calls show() of its backend, which hands the chart over.
charts = os.path.join(folder, 'charts')
os.makedirs(charts)
with open(os.path.join(charts, 'botsailer_charts.py'), 'w', encoding='utf-8') as file:
    file.write('from matplotlib.backends.backend_agg import FigureCanvasAgg as FigureCanvas\n'
               'import __main__\nshow = __main__.save_figures\n')
sys.path.append(charts)
os.environ['MPLBACKEND'] = 'module://botsailer_charts'
# Worker processes of multiprocessing would otherwise run this file, and with it the script, again.
del __file__
sys.path.insert(0, os.getcwd())
scope = {'__name__': '__main__', '__builtins__': __builtins__, 'html_to_pdf': html_to_pdf}
sys.argv = ['script.py']
code = 0


def show(value):
    if value is not None:
        print(value.to_string(max_rows=60, max_cols=30) if hasattr(value, 'to_string') and hasattr(value, 'iloc') else repr(value))


sys.addaudithook(audit)
try:
    tree = ast.parse(job['code'], 'script.py')
    last = tree.body.pop() if tree.body and isinstance(tree.body[-1], ast.Expr) else None
    import linecache
    linecache.cache['script.py'] = (len(job['code']), None, job['code'].splitlines(True), 'script.py')
    exec(compile(tree, 'script.py', 'exec'), scope)
    if last:
        show(eval(compile(ast.Expression(last.value), 'script.py', 'eval'), scope))
except SystemExit as stop:
    code = stop.code if isinstance(stop.code, int) else 0 if stop.code is None else (print(stop.code, file=sys.stderr), 1)[1]
except BaseException as error:
    code = 1
    # Leave out the lines of this runner.
    trace = error.__traceback__
    while trace and trace.tb_frame.f_code.co_filename != 'script.py':
        trace = trace.tb_next
    traceback.print_exception(type(error), error, trace)
if 'matplotlib.pyplot' in sys.modules:
    save_figures()
# Close files the script left open, so their contents are complete.
scope.clear()
gc.collect()
files = [path for path in written if os.path.isfile(path)]
if files:
    print('\nFiles written:')
    for path in files[:40]:
        inside = os.path.normcase(path).startswith(os.path.normcase(os.path.realpath(job['project'])) + os.sep)
        print('- ' + (os.path.relpath(path, job['project']).replace('\\', '/') if inside else path) + f' ({os.path.getsize(path):,} bytes)')
sys.exit(code)
