import { chromium, type BrowserContext, type Page, type Frame, type Locator } from 'playwright';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const hash = (value: string) => createHash('sha256').update(value).digest('hex');
export interface Settings {
  url: string;
  dataDir: string;
  headless?: boolean;
  timeout?: number;
  saveSelector?: string;
  previewSelector?: string;
}
export interface Target { pageId: string; frame?: number }
type LogEntry = { sequence: number; pageId: string; kind: string; message: string; time: string };

export class Studio {
  private context?: BrowserContext;
  private pages = new Map<string, Page>();
  private editorId?: string;
  private previewId?: string;
  private logs: LogEntry[] = [];
  private sequence = 0;
  private tail: Promise<unknown> = Promise.resolve();
  readonly timeout: number;
  readonly origin: string;
  constructor(readonly settings: Settings) {
    const url = new URL(settings.url);
    if (url.protocol !== 'http:' || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
      throw new Error('STUDIO_URL muss eine lokale HTTP-Adresse sein.');
    }
    this.origin = url.origin;
    this.timeout = settings.timeout ?? 10000;
  }
  serial<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.tail.then(operation);
    this.tail = next.catch(() => undefined);
    return next;
  }
  private allowed(url: string) {
    try { return new URL(url).origin === this.origin; } catch { return false; }
  }
  private record(pageId: string, kind: string, message: string) {
    this.logs.push({ sequence: ++this.sequence, pageId, kind, message: message.slice(0, 8000), time: new Date().toISOString() });
    if (this.logs.length > 1000) this.logs.shift();
  }
  private track(page: Page): string {
    for (const [id, existing] of this.pages) if (page === existing) return id;
    const id = randomUUID();
    this.pages.set(id, page);
    page.on('console', msg => this.record(id, msg.type(), msg.text()));
    page.on('pageerror', err => this.record(id, 'pageerror', err.message));
    page.on('requestfailed', req => this.record(id, 'requestfailed', `${req.url()} ${req.failure()?.errorText}`));
    page.on('dialog', dialog => { this.record(id, 'dialog', dialog.message()); void dialog.dismiss().catch(() => {}); });
    page.on('close', () => this.pages.delete(id));
    return id;
  }
  async connect() {
    // Probe before launching, so a stopped Studio does not leave an empty browser behind.
    try {
      const response = await fetch(this.settings.url, { signal: AbortSignal.timeout(this.timeout), redirect: 'manual' });
      if (response.status >= 400) throw new Error(`HTTP ${response.status}`);
    } catch (error) {
      throw new Error(`Studio unter ${this.settings.url} nicht erreichbar. Vuforia Studio starten und studio_connect erneut aufrufen. ${String(error)}`);
    }
    if (!this.context) {
      await mkdir(this.settings.dataDir, { recursive: true });
      this.context = await chromium.launchPersistentContext(path.join(this.settings.dataDir, 'browser'), {
        headless: this.settings.headless ?? false, acceptDownloads: false,
      });
      this.context.setDefaultTimeout(this.timeout);
      this.context.setDefaultNavigationTimeout(this.timeout);
      await this.context.route('**/*', async route => {
        const req = route.request();
        if (req.isNavigationRequest() && !this.allowed(req.url())) {
          await route.abort('blockedbyclient');
        } else await route.continue();
      });
      this.context.on('page', page => this.track(page));
      this.context.on('close', () => { this.context = undefined; this.pages.clear(); this.editorId = undefined; });
      for (const page of this.context.pages()) this.track(page);
    }
    let editor = this.editorId ? this.pages.get(this.editorId) : undefined;
    if (!editor || editor.isClosed()) {
      editor = [...this.pages].find(([id, p]) => id !== this.previewId && p.url() === 'about:blank')?.[1]
        ?? await this.context.newPage();
      await editor.goto(this.settings.url, { waitUntil: 'domcontentloaded' });
      this.editorId = this.track(editor);
    }
    return { editorPageId: this.editorId, pages: await this.listPages() };
  }
  async listPages() {
    return Promise.all([...this.pages].map(async ([pageId, p]) => ({ pageId, url: p.url(), title: await p.title().catch(() => ''),
      frames: p.frames().map((f, index) => ({ index, name: f.name(), url: f.url() })) })));
  }
  private page(id: string): Page {
    const page = this.pages.get(id);
    if (!page || page.isClosed()) throw new Error('Seite geschlossen oder unbekannt. studio_connect aufrufen.');
    if (!this.allowed(page.url())) throw new Error('Diese Seite gehört nicht zur konfigurierten Studio-Origin.');
    return page;
  }
  private target(target: Target): Page | Frame {
    const page = this.page(target.pageId);
    if (target.frame === undefined) return page;
    const frame = page.frames()[target.frame];
    if (!frame || !(this.allowed(frame.url()) || frame.url() === 'about:blank')) throw new Error('Frame unbekannt oder nicht lokal.');
    return frame;
  }
  async inspect(target: Target, screenshot = false) {
    const scope = this.target(target);
    const state = await scope.evaluate(() => ({
      title: document.title, url: location.href,
      text: document.body?.innerText.slice(0, 20000) ?? '',
      elements: [...document.querySelectorAll('button,a,input,textarea,select,[role="button"],[contenteditable="true"]')]
        .filter(el => el.getClientRects().length).slice(0, 250).map(el => ({
          tag: el.tagName.toLowerCase(), id: el.id, role: el.getAttribute('role'),
          name: el.getAttribute('aria-label') ?? el.getAttribute('title') ?? el.textContent?.trim().slice(0, 150),
          type: el.getAttribute('type'), placeholder: el.getAttribute('placeholder'),
        })),
    }));
    return { ...state, pages: await this.listPages(), screenshot: screenshot ? await this.page(target.pageId).screenshot() : undefined };
  }
  async action(target: Target, input: { action: string; selector?: string; role?: string; name?: string; value?: string }) {
    const scope = this.target(target);
    if (input.action === 'reload') {
      await this.page(target.pageId).reload({ waitUntil: 'domcontentloaded' });
    } else {
      if (!input.selector && !(input.role && input.name)) throw new Error('selector oder role + name erforderlich.');
      const locator = input.selector ? scope.locator(input.selector) : scope.getByRole(input.role as Parameters<Page['getByRole']>[0], { name: input.name, exact: true });
      if (input.action === 'click') await locator.click();
      else if (input.action === 'fill') await locator.fill(input.value ?? '');
      else if (input.action === 'select') await locator.selectOption(input.value ?? '');
      else if (input.action === 'press') await locator.press(input.value ?? 'Enter');
      else throw new Error('Unbekannte Aktion.');
    }
    return { pages: await this.listPages() };
  }
  async evaluate(target: Target, code: string, argument: unknown) {
    const scope = this.target(target);
    // Function receives only a JSON argument in the page VM, never Node globals.
    const execution = scope.evaluate(async ({ source, arg }) => {
      const fn = (0, eval)(`(${source})`);
      if (typeof fn !== 'function') throw new Error('code muss ein Funktionsausdruck sein: async (arg) => { ... }');
      const result = await fn(arg);
      const json = JSON.stringify(result ?? null);
      if (json.length > 100000) throw new Error('Ergebnis größer als 100 KB.');
      return JSON.parse(json);
    }, { source: code, arg: argument });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([execution, new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          // Closing the target stops runaway scripts, including a busy JS loop.
          const page = this.pages.get(target.pageId);
          this.pages.delete(target.pageId);
          void page?.close({ runBeforeUnload: false }).catch(() => {});
          reject(new Error('JavaScript-Zeitlimit erreicht; Zielseite wird geschlossen. Erneut verbinden.'));
        }, this.timeout);
      })]);
    } finally { clearTimeout(timer); }
  }
  getLogs(after = 0) { return { entries: this.logs.filter(entry => entry.sequence > after), cursor: this.sequence,
    truncated: this.logs.length > 0 && after < this.logs[0].sequence - 1 }; }

  private async view(page: Page, view: string) {
    // Accept only the displayed view name, never a filesystem path.
    if (!view || /[\\/\r\n]/.test(view)) throw new Error('view muss ein Ansichtsname sein, z. B. Startseite.js.');
    await page.getByText(view.endsWith('.js') ? view : `${view}.js`, { exact: true }).click();
    await page.locator('.CodeMirror:visible, .ace_editor:visible, .monaco-editor:visible, textarea[data-studio-code]:visible').first().waitFor();
  }
  private async editorOperation(page: Page, value?: string): Promise<string> {
    return page.evaluate(({ write, value }) => {
      const visible = (selector: string) => [...document.querySelectorAll(selector)].filter(el => el.getClientRects().length);
      const candidates = visible('.CodeMirror, .ace_editor, .monaco-editor, textarea[data-studio-code]');
      if (candidates.length !== 1) throw new Error(`Erwartet genau einen sichtbaren Code-Editor, gefunden: ${candidates.length}.`);
      const element = candidates[0] as HTMLElement;
      const win = window as any;
      if (element.matches('.CodeMirror')) {
        const editor = (element as any).CodeMirror;
        if (!editor) throw new Error('CodeMirror-API nicht verfügbar.');
        if (write) { editor.setValue(value); editor.save(); }
        return editor.getValue();
      }
      if (element.matches('.ace_editor')) {
        const editor = (element as any).env?.editor ?? win.ace?.edit(element);
        if (!editor) throw new Error('Ace-API nicht verfügbar.');
        if (write) editor.setValue(value, -1);
        return editor.getValue();
      }
      if (element.matches('.monaco-editor')) {
        const editors = win.monaco?.editor?.getEditors?.() ?? [];
        const editor = editors.find((e: any) => e.getDomNode() === element);
        if (!editor) throw new Error('Monaco-Editorinstanz nicht eindeutig zugänglich.');
        if (write) editor.setValue(value);
        return editor.getValue();
      }
      const textarea = element as HTMLTextAreaElement;
      if (write) {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, value);
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
        textarea.dispatchEvent(new Event('change', { bubbles: true }));
      }
      return textarea.value;
    }, { write: value !== undefined, value });
  }
  async readCode(pageId: string, view: string) {
    const page = this.page(pageId);
    await this.view(page, view);
    const code = await this.editorOperation(page);
    return { view, code, hash: hash(code), projectUrl: page.url() };
  }
  async writeCode(pageId: string, view: string, code: string, expectedHash: string, projectUrl: string) {
    const page = this.page(pageId);
    if (page.url() !== projectUrl) throw new Error('Projekt gewechselt. Code erneut lesen.');
    const current = await this.readCode(pageId, view);
    if (current.hash !== expectedHash) throw new Error('Code zwischenzeitlich geändert. Erneut lesen; nichts überschrieben.');
    const save: Locator = this.settings.saveSelector ? page.locator(this.settings.saveSelector) : page.getByRole('button', { name: /^(save|speichern)$/i });
    if (await save.count() !== 1 || !await save.isVisible()) {
      throw new Error('Speichern-Schaltfläche nicht eindeutig verfügbar. STUDIO_SAVE_SELECTOR konfigurieren. Code unverändert.');
    }
    const backupDir = path.join(this.settings.dataDir, 'backups');
    await mkdir(backupDir, { recursive: true });
    const backup = path.join(backupDir, `${Date.now()}-${randomUUID()}.json`);
    await writeFile(backup, JSON.stringify({ ...current, savedAt: new Date().toISOString() }, null, 2), { flag: 'wx' });
    try {
      // Recheck after backup I/O before touching the editor.
      if (hash(await this.editorOperation(page)) !== expectedHash) throw new Error('Code während der Sicherung geändert.');
      await this.editorOperation(page, code);
      await save.click();
      // Wait for pending UI persistence, then reload and verify the persisted value.
      await page.waitForLoadState('networkidle');
      await page.reload({ waitUntil: 'domcontentloaded' });
      const persisted = await this.readCode(pageId, view);
      if (persisted.code !== code) throw new Error('Gespeicherter Inhalt stimmt nach Neuladen nicht überein.');
      return { ...persisted, backup, verified: true };
    } catch (error) {
      throw new Error(`Speicherung nicht bestätigt; Zustand im Studio prüfen. Sicherung: ${backup}. ${String(error)}`);
    }
  }
  async preview(pageId: string) {
    const page = this.page(pageId);
    const previous = this.previewId ? this.pages.get(this.previewId) : undefined;
    if (previous && !previous.isClosed() && this.allowed(previous.url())) {
      await previous.reload({ waitUntil: 'domcontentloaded' });
      return { previewPageId: this.previewId, pages: await this.listPages() };
    }
    const locator = this.settings.previewSelector ? page.locator(this.settings.previewSelector) : page.getByRole('button', { name: /^(preview|vorschau)$/i });
    const popupPromise = page.waitForEvent('popup', { timeout: this.timeout }).catch(() => undefined);
    await locator.click();
    const popup = await popupPromise;
    if (popup) await popup.waitForLoadState('domcontentloaded');
    this.previewId = popup ? this.track(popup) : undefined;
    return { previewPageId: this.previewId, pages: await this.listPages(),
      note: popup ? undefined : 'Kein neues Fenster; eingebettete Vorschau über studio_inspect und Frame-Index auswählen.' };
  }
  async close() { await this.context?.close(); }
}
