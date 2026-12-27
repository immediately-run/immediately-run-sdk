/**
 * @jest-environment jsdom
 */
// R3-1395: an edit to the author token file restyles an open page in a stage frame, which is
// never sent the `editor:read` change channel. Only what the sandbox runtime provides is stood
// in for: its message bus, its shared filesystem and `onFilesChanged`. The SDK's transport, its
// fs and the hook are the real ones.
import { StrictMode } from 'react';
import { TextDecoder, TextEncoder } from 'node:util';

// jsdom has neither; the fs surface and the token parser use them, as in a browser.
Object.assign(globalThis, { TextDecoder, TextEncoder });
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { act } from 'react';
import { createRoot } from 'react-dom/client';

import { Prose } from './components/Prose';
import { FS_CHANGE } from './generated/protocol';
import { PROSE_MARKER_FILE, PROSE_TOKEN_FILE } from './proseTokens';

type Handler = (msg: unknown) => void;
const handlers = new Set<Handler>();
const updates = new Set<(paths: string[]) => void>();
const files = new Map<string, string>();
/** Reads of a token file; the lookup reads markers too. */
let reads: string[] = [];
/** When set, the next read of a token file keeps its text and waits for this. */
let held: Promise<void> | null = null;

const enoent = () => Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
const contentOf = (path: string): string => {
  const text = files.get(path);
  if (text === undefined) throw enoent();
  return text;
};

const runtime = globalThis as { __immediatelyRun__?: unknown; __sandpackSharedFs?: unknown };
beforeAll(() => {
  runtime.__immediatelyRun__ = {
    appMountPath: '/app',
    onFilesChanged: (listener: (paths: string[]) => void) => {
      updates.add(listener);
      return () => updates.delete(listener);
    },
    transport: {
      sendMessage: () => {},
      protocolRequest: async () => undefined,
      onMessage: (h: Handler) => {
        handlers.add(h);
        return { dispose: () => handlers.delete(h) };
      },
    },
  };
  runtime.__sandpackSharedFs = {
    promises: {
      stat: async (path: string) => {
        const size = contentOf(path).length;
        return { size, mtimeMs: 0, isFile: () => true, isDirectory: () => false };
      },
      readFile: async (path: string) => {
        const text = contentOf(path);
        if (!path.endsWith('.css')) return text;
        reads.push(path);
        const wait = held;
        held = null;
        await wait;
        return text;
      },
      writeFile: async () => {},
      readdir: async () => [],
    },
  };
});
afterAll(() => {
  delete runtime.__immediatelyRun__;
  delete runtime.__sandpackSharedFs;
});

let warnings: jest.SpyInstance;
beforeEach(() => {
  files.clear();
  reads = [];
  warnings = jest.spyOn(console, 'warn').mockImplementation(() => {});
});
/** The pages that a test has opened, so that one that fails leaves none to the next. */
const pages = new Set<() => void>();
afterEach(() => {
  pages.forEach((close) => close());
  held = null;
  warnings.mockRestore();
});

/** Hold the next read of a token file until the returned function is called. */
const hold = (): (() => void) => {
  let release = () => {};
  held = new Promise((resolve) => (release = resolve));
  return release;
};
const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

const notify = (path: string) => [...updates].forEach((listener) => listener([`/${path}`]));
const announce = async (path: string) => {
  act(() => notify(path));
  await settle();
};
const put = (path: string, text: string) => files.set(`/app/${path}`, text);
const edit = async (path: string, text: string) => {
  put(path, text);
  await announce(path);
};

/** Open a page as `boot` does, under StrictMode. */
const open = async (filename: string) => {
  const container = document.createElement('div');
  const root = createRoot(container);
  const show = async (file: string) => {
    act(() =>
      root.render(
        <StrictMode>
          <Prose filename={file} />
        </StrictMode>,
      ),
    );
    await settle();
  };
  const close = () => {
    if (pages.delete(close)) act(() => root.unmount());
  };
  pages.add(close);
  await show(filename);
  return {
    show,
    accent: () => (container.firstElementChild as HTMLElement).style.getPropertyValue('--accent'),
    close,
  };
};
const accent = (value: string) => `:root { --accent: ${value}; }`;

describe('the author token file in a stage frame', () => {
  it('restyles the open page when the file is edited, created or deleted', async () => {
    const page = await open('README.md');
    expect(page.accent()).toBe('');
    await edit(PROSE_TOKEN_FILE, accent('red'));
    expect(page.accent()).toBe('red');
    await edit(PROSE_TOKEN_FILE, accent('blue'));
    expect(page.accent()).toBe('blue');
    files.delete(`/app/${PROSE_TOKEN_FILE}`);
    await announce(PROSE_TOKEN_FILE);
    expect(page.accent()).toBe('');
    page.close();
  });

  it('restyles it when a marker on the way up changes which file governs', async () => {
    put(PROSE_TOKEN_FILE, accent('red'));
    put('guide/house.css', accent('green'));
    const page = await open('guide/intro.md');
    expect(page.accent()).toBe('red');
    await edit(`guide/${PROSE_MARKER_FILE}`, JSON.stringify({ styles: 'house.css' }));
    expect(page.accent()).toBe('green');
    await edit('guide/house.css', accent('blue'));
    expect(page.accent()).toBe('blue');
    page.close();
  });

  it('reads once per load and once per change, and warns once per read', async () => {
    put(PROSE_TOKEN_FILE, 'a[href] { color: red; }');
    const refusals = () => warnings.mock.calls.filter(([m]) => String(m).includes('is refused'));
    const page = await open('README.md');
    expect(reads).toEqual([`/app/${PROSE_TOKEN_FILE}`]);
    expect(refusals()).toHaveLength(1);

    await edit(PROSE_TOKEN_FILE, 'b[href] { color: red; }');
    expect(reads).toHaveLength(2);
    expect(refusals()).toHaveLength(2);

    await edit('src/App.tsx', 'export default 1;');
    expect(reads).toHaveLength(2);
    page.close();
  });

  it.each([
    ['an edit', 'README.md', () => edit(PROSE_TOKEN_FILE, accent('blue'))],
    ['a move to a page another file governs', 'guide/intro.md', async () => {}],
  ])('%s during a read starts its own, and the late one is dropped', async (_, next, change) => {
    put(PROSE_TOKEN_FILE, accent('red'));
    put(`guide/${PROSE_TOKEN_FILE}`, accent('blue'));
    const release = hold();
    const page = await open('README.md');
    expect(page.accent()).toBe('');

    await change();
    await page.show(next);
    expect(page.accent()).toBe('blue');
    release();
    await settle();
    expect(page.accent()).toBe('blue');
    page.close();
  });

  // IR-331: only the read itself finds out which file a marker names.
  describe('while the file that a marker names is being read', () => {
    const names = (dir: string, styles: string) => put(`${dir}${PROSE_MARKER_FILE}`, JSON.stringify({ styles }));
    beforeEach(() => {
      names('', 'house.css');
      put('house.css', accent('red'));
    });

    it('an edit to it is read afterwards, once', async () => {
      const release = hold();
      const page = await open('README.md');
      await edit('house.css', accent('green'));
      await edit('house.css', accent('blue'));
      release();
      await settle();
      expect(page.accent()).toBe('blue');
      expect(reads).toHaveLength(2);
      page.close();
    });

    it('so is one after a move to a page that another file governs', async () => {
      names('guide/', 'guide.css');
      put('guide/guide.css', accent('green'));
      const page = await open('README.md');
      const release = hold();
      await page.show('guide/intro.md');
      await edit('house.css', accent('black')); // the last page's, which starts no read any more
      expect(reads).toHaveLength(2);
      await edit('guide/guide.css', accent('blue'));
      release();
      await settle();
      expect(page.accent()).toBe('blue');
      page.close();
    });

    it('so is one after the marker has changed to name another file', async () => {
      put('new.css', accent('green'));
      const page = await open('README.md');
      expect(page.accent()).toBe('red');
      const release = hold();
      names('', 'new.css');
      await announce(PROSE_MARKER_FILE);
      await edit('new.css', accent('blue'));
      release();
      await settle();
      expect(page.accent()).toBe('blue');
      page.close();
    });

    it('so is one that comes when it has just been read, before the page shows it', async () => {
      const release = hold();
      const page = await open('README.md');
      // Nothing is rendered until the end of this.
      await act(async () => {
        release();
        await new Promise((resolve) => setTimeout(resolve, 0));
        put('house.css', accent('blue'));
        notify('house.css');
      });
      await settle();
      expect(page.accent()).toBe('blue');
      page.close();
    });

    it('an edit to some other file starts no second read', async () => {
      const release = hold();
      const page = await open('README.md');
      await edit('src/App.tsx', 'export default 1;');
      await edit('other.css', accent('blue'));
      release();
      await settle();
      expect(page.accent()).toBe('red');
      expect(reads).toHaveLength(1);
      page.close();
    });
  });

  it('does not listen to the working-tree channel, whose tree may be another repository', async () => {
    put(PROSE_TOKEN_FILE, accent('red'));
    const page = await open('README.md');
    const before = reads.length;
    act(() => [...handlers].forEach((h) => h({ type: FS_CHANGE, paths: [`/${PROSE_TOKEN_FILE}`], epoch: 1 })));
    await settle();
    expect(reads).toHaveLength(before);
    page.close();
  });

  it('stops listening when the page closes', async () => {
    const page = await open('README.md');
    expect(updates.size).toBe(1);
    page.close();
    expect(updates.size).toBe(0);
  });

  it('still applies the file on load where the sandbox announces nothing', async () => {
    const runtimeGlobal = runtime.__immediatelyRun__ as { onFilesChanged?: unknown };
    const { onFilesChanged } = runtimeGlobal;
    delete runtimeGlobal.onFilesChanged;
    put(PROSE_TOKEN_FILE, accent('red'));
    const page = await open('README.md');
    expect(page.accent()).toBe('red');
    page.close();
    runtimeGlobal.onFilesChanged = onFilesChanged;
  });
});
