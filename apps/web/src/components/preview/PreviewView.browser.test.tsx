import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  BUILT_IN_BROWSER_PROFILES,
  DEFAULT_BROWSER_PROFILE_ID,
} from "@t3tools/contracts/browserProfile";
import {
  DEFAULT_PREVIEW_APPEARANCE,
  DEFAULT_PREVIEW_ZOOM_FACTOR,
  FILL_PREVIEW_VIEWPORT,
} from "@t3tools/contracts/preview";
import { type ComponentProps, useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";

import type { PreviewableServer } from "./useDiscoveredLocalServers";

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(async (_tabId: string, _url: string): Promise<void> => undefined),
  rememberPreviewUrl: vi.fn(),
  readPreparedConnection: vi.fn(() => ({ httpBaseUrl: "http://172.25.85.75:3773" })),
  readEnvironmentScope: vi.fn((_environmentId?: unknown, _scope?: unknown) => true),
  setAnnotationSendEnabled: vi.fn(async (_tabId: string, _enabled: boolean): Promise<void> => {}),
  cancelPickElement: vi.fn(async (_tabId: string) => undefined),
  openPictureInPicture: vi.fn(async (_tabId: string): Promise<void> => undefined),
  closePictureInPicture: vi.fn(async (_tabId: string): Promise<void> => undefined),
  pickElement: vi.fn(),
  addPreviewAnnotation: vi.fn(),
  addImage: vi.fn(),
  pictureInPicture: false,
  showEmptyState: false,
  idleServerTab: false,
  idleDesktopTab: false,
  idleDesktopOverlay: false,
  loading: false,
  unreachableDesktopOverlay: false,
  nativeServerTab: false,
  streamedServerTab: false,
  serverEpoch: null as string | null,
  servers: [] as PreviewableServer[],
  primaryEnvironmentId: null as string | null,
  recordingTabIds: new Set<string>(),
  recordingRuntimeTabId: null as string | null,
  recordVisitForThread: vi.fn(),
  captureScreenshot: vi.fn(),
  stopBrowserRecording: vi.fn(),
  readArtifact: vi.fn(async (_path: string) => new Uint8Array([1, 2, 3])),
}));

const STUB_BROWSER_DEFAULTS = {
  viewport: FILL_PREVIEW_VIEWPORT,
  zoomFactor: DEFAULT_PREVIEW_ZOOM_FACTOR,
  appearance: DEFAULT_PREVIEW_APPEARANCE,
  autoShowFloatingPreview: true,
  profiles: BUILT_IN_BROWSER_PROFILES,
  profileId: DEFAULT_BROWSER_PROFILE_ID,
};

// The desktop bridge only exists inside Electron; the view reads it once at import.
vi.mock(import("./previewBridge"), async (original) => ({
  ...(await original()),
  previewBridge: {
    navigate: mocks.navigate,
    pickElement: mocks.pickElement,
    captureScreenshot: mocks.captureScreenshot,
    readArtifact: mocks.readArtifact,
    revealArtifact: vi.fn(async () => undefined),
    annotationVoice: { onEvent: () => () => {}, update: async () => {} },
    setAnnotationSendEnabled: mocks.setAnnotationSendEnabled,
    cancelPickElement: mocks.cancelPickElement,
    refresh: vi.fn(async () => undefined),
    goBack: vi.fn(async () => undefined),
    goForward: vi.fn(async () => undefined),
    hardReload: vi.fn(async () => undefined),
    openDevTools: vi.fn(async () => undefined),
    setColorScheme: vi.fn(async () => undefined),
    zoomIn: vi.fn(async () => undefined),
    zoomOut: vi.fn(async () => undefined),
    resetZoom: vi.fn(async () => undefined),
    clearCookies: vi.fn(async () => undefined),
    clearCache: vi.fn(async () => undefined),
    pictureInPicture: {
      open: mocks.openPictureInPicture,
      close: mocks.closePictureInPicture,
    },
    findInPage: vi.fn(async () => undefined),
    stopFindInPage: vi.fn(async () => undefined),
    onFindResult: vi.fn(() => () => undefined),
  } as never,
}));
vi.mock(import("~/browserHistoryStore"), async (original) => ({
  ...(await original()),
  recordVisitForThread: mocks.recordVisitForThread,
}));
vi.mock(import("~/state/session"), async (original) => ({
  ...(await original()),
  readPreparedConnection: mocks.readPreparedConnection as never,
  readEnvironmentScope: mocks.readEnvironmentScope,
  useEnvironmentScope: mocks.readEnvironmentScope,
}));
vi.mock(import("~/browser/browserDefaults"), async (original) => ({
  ...(await original()),
  useBrowserDefaults: () => STUB_BROWSER_DEFAULTS,
  getBrowserDefaults: () => STUB_BROWSER_DEFAULTS,
}));
vi.mock(import("~/previewStateStore"), async (original) => ({
  ...(await original()),
  rememberPreviewUrl: mocks.rememberPreviewUrl,
  useThreadPreviewState: (() => ({
    activeTabId: "tab-1",
    serverEpoch: mocks.serverEpoch,
    desktopByTabId: {
      "tab-1": {
        hasWebContents: true,
        navStatus: mocks.idleDesktopOverlay
          ? { _tag: "Idle" }
          : mocks.unreachableDesktopOverlay
            ? {
                _tag: "LoadFailed",
                url: "http://example.com/",
                title: "",
                code: -2,
                description: "ERR_FAILED",
              }
            : { _tag: "Success", url: "http://example.com/", title: "Example" },
        canGoBack: false,
        canGoForward: false,
        loading: mocks.loading,
        zoomFactor: 1,
        pictureInPicture: mocks.pictureInPicture,
        colorScheme: "system",
        audioMuted: false,
        audible: false,
        controller: "none",
      },
    },
    recentlySeenUrls: [],
    sessions: mocks.showEmptyState
      ? {}
      : mocks.idleServerTab || mocks.idleDesktopTab
        ? {
            "tab-1": {
              threadId: "thread-1",
              tabId: "tab-1",
              runtime: mocks.idleDesktopTab ? "desktop" : "server",
              navStatus: { _tag: "Idle" },
              canGoBack: false,
              canGoForward: false,
              updatedAt: "2026-07-13T00:00:00.000Z",
            },
          }
        : {
            "tab-1": {
              threadId: "thread-1",
              tabId: "tab-1",
              runtime: mocks.nativeServerTab || mocks.streamedServerTab ? "server" : "desktop",
              navStatus: { _tag: "Success", url: "http://example.com/", title: "Example" },
              canGoBack: false,
              canGoForward: false,
              updatedAt: "2026-07-13T00:00:00.000Z",
            },
          },
  })) as never,
}));
vi.mock(import("~/connection/catalog"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  const actual = await original();
  const catalogValueAtom = Atom.make({
    isReady: true,
    entries: new Map([[EnvironmentId.make("environment-1"), { target: { label: "WSL" } }]]),
  });
  return {
    ...actual,
    environmentCatalog: {
      ...actual.environmentCatalog,
      catalogValueAtom: catalogValueAtom as never,
    },
  };
});
vi.mock(import("~/state/environments"), async (original) => ({
  ...(await original()),
  useEnvironmentHttpBaseUrl: () => "http://172.25.85.75:3773",
  usePrimaryEnvironmentId: () => mocks.primaryEnvironmentId as never,
}));
vi.mock(import("~/browser/browserRecording"), async (original) => ({
  ...(await original()),
  findActiveBrowserRecordingRuntimeTabId: () => mocks.recordingRuntimeTabId,
  useActiveBrowserRecordingTabIds: () => mocks.recordingTabIds,
  stopBrowserRecording: mocks.stopBrowserRecording,
}));
vi.mock(import("./useDiscoveredLocalServers"), async (original) => ({
  ...(await original()),
  useDiscoveredLocalServers: () => mocks.servers,
}));
vi.mock(import("./usePreviewSession"), async (original) => ({
  ...(await original()),
  usePreviewSession: () => {},
}));

// Capture toasts belong to the capture's thread and only render while it is open.
vi.mock(import("~/hooks/useThreadRouteTarget"), async (original) => ({
  ...(await original()),
  useThreadRouteTarget: () => ({
    kind: "server" as const,
    threadRef: { environmentId: "environment-1", threadId: "thread-1" } as never,
  }),
}));

vi.mock(import("~/browser/previewRuntime"), async (original) => ({
  ...(await original()),
  useRendersServerTabNatively: () => mocks.nativeServerTab,
}));

vi.mock(import("~/browser/browserViewportActions"), { spy: true });
// The real surface opens a preview stream to the server; only its box matters here.
vi.mock(import("~/browser/ServerBrowserSurface"), async (original) => ({
  ...(await original()),
  ServerBrowserSurface: ((props: { className?: string }) => (
    <div data-testid="server-browser-surface" className={props.className} />
  )) as never,
}));

import { useComposerDraftStore } from "~/composerDraftStore";
import { useBrowserPointerStore } from "~/browser/browserPointerStore";
import { previewRuntimeTabId } from "~/browser/previewRuntimeTabId";
import { usePreviewMiniPlayerStore } from "~/previewMiniPlayerStore";
import { PreviewView } from "./PreviewView";
import { ChromeBookmarks, chromeBookmarks } from "./ChromeBookmarks";
import { BrowserMachines } from "./BrowserMachines";
import { BrowserImportTarget } from "./ChromeLoginImport";
import { BrowserBookmarks } from "./BrowserToolbar";
import { ToastProvider } from "~/components/ui/toast";
import { ComposerHandleContext } from "~/composerHandleContext";
import type { ChatComposerHandle } from "../chat/ChatComposer";

const TEST_THREAD_REF = {
  environmentId: EnvironmentId.make("environment-1"),
  threadId: ThreadId.make("thread-1"),
} as const;
const TEST_RUNTIME_TAB_ID = previewRuntimeTabId(TEST_THREAD_REF, null, "tab-1");

function view(onSendAnnotation?: ComponentProps<typeof PreviewView>["onSendAnnotation"]) {
  return (
    <PreviewView
      threadRef={TEST_THREAD_REF}
      tabId="tab-1"
      visible
      {...(onSendAnnotation ? { onSendAnnotation } : {})}
    />
  );
}

// The mocked modules and stores are shared by the whole file, so every test starts by
// resetting them.
function setup() {
  vi.clearAllMocks();
  mocks.readEnvironmentScope.mockReset().mockReturnValue(true);
  mocks.setAnnotationSendEnabled.mockReset().mockResolvedValue(undefined);
  mocks.pickElement.mockReset();
  mocks.pictureInPicture = false;
  mocks.showEmptyState = false;
  mocks.idleServerTab = false;
  mocks.idleDesktopTab = false;
  mocks.idleDesktopOverlay = false;
  mocks.loading = false;
  mocks.unreachableDesktopOverlay = false;
  mocks.nativeServerTab = false;
  mocks.streamedServerTab = false;
  mocks.serverEpoch = null;
  mocks.servers = [];
  mocks.primaryEnvironmentId = null;
  mocks.recordingTabIds = new Set();
  mocks.recordingRuntimeTabId = null;
  useComposerDraftStore.setState({
    addPreviewAnnotation: mocks.addPreviewAnnotation,
    addImage: mocks.addImage,
  });
  usePreviewMiniPlayerStore.setState({ byThreadKey: {} });
  useBrowserPointerStore.setState({ byTabId: {} });
}

it("shows searchable Chrome favorites in order without navigating until selected", async () => {
  const folder = {
    type: "folder",
    name: "Work",
    children: Array.from({ length: 10 }, (_, i) => ({
      name: `Project ${i}`,
      type: "url",
      url: `https://project-${i}.test/`,
    })),
  };
  const entries = chromeBookmarks(
    JSON.stringify({
      roots: {
        bookmark_bar: {
          children: [
            { type: "url", name: "Home", url: "https://home.test" },
            folder,
            { type: "url", name: "Repeated home", url: "https://home.test/" },
            { type: "url", name: "Script", url: "javascript:void(0)" },
            { type: "url", name: "Local", url: "file:///example" },
          ],
        },
        other: { children: [{ type: "url", name: "Other", url: "https://other.test" }] },
      },
    }),
  );
  expect(chromeBookmarks("{")).toEqual([]);
  expect(entries).toHaveLength(12);
  expect(entries[1]?.folder).toBe("Work");
  const onOpen = vi.fn();
  await using screen = await render(
    <ChromeBookmarks thread={TEST_THREAD_REF} entries={entries} onOpen={onOpen} disabled={false} />,
  );
  expect(onOpen).not.toHaveBeenCalled();
  const search = screen.getByPlaceholder("Search");
  await search.fill("Project 5");
  await expect.element(screen.getByRole("button", { name: "Home" })).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Project 5" }).click();
  expect(onOpen).toHaveBeenCalledExactlyOnceWith("https://project-5.test/");
});

it("selects the nearest 32px local PNG only for exact bookmark URLs", async () => {
  const [{ default: initSqlJs }, { default: wasmUrl }, { bookmarkIcons }] = await Promise.all([
    import("sql.js"),
    import("sql.js/dist/sql-wasm.wasm?url"),
    import("./bookmarkIcons"),
  ]);
  const sql = await initSqlJs({ locateFile: () => wasmUrl });
  const db = new sql.Database();
  try {
    db.exec(`CREATE TABLE icon_mapping(page_url TEXT, icon_id INTEGER);
      CREATE TABLE favicon_bitmaps(icon_id INTEGER, width INTEGER, image_data BLOB);
      INSERT INTO icon_mapping VALUES ('https://a.test/',1),('https://b.test/',2);
      INSERT INTO favicon_bitmaps VALUES (1,16,x'89504e470d0a1a0a10'),(1,32,x'89504e470d0a1a0a20'),(2,32,x'89504e470d0a1a0a40');`);
    const icons = await bookmarkIcons(db.export(), ["https://a.test/", "https://b.test/other"]);
    expect([...icons]).toEqual([["https://a.test/", "data:image/png;base64,iVBORw0KGgog"]]);
  } finally {
    db.close();
  }
});

it("reads an icon file over 1 MiB and retains good images across failed and partial refreshes", async () => {
  const [{ default: initSqlJs }, { default: wasmUrl }, { bookmarkIconCache, readBookmarkIcons }] =
    await Promise.all([
      import("sql.js"),
      import("sql.js/dist/sql-wasm.wasm?url"),
      import("./bookmarkIcons"),
    ]);
  const sql = await initSqlJs({ locateFile: () => wasmUrl });
  const db = new sql.Database();
  const urls = ["https://one.test/", "https://two.test/path"];
  const png = document.createElement("canvas");
  png.width = 32;
  png.height = 32;
  const icon = png.toDataURL();
  const bytes = Uint8Array.from(atob(icon.split(",")[1]!), (c) => c.charCodeAt(0));
  db.exec(`CREATE TABLE icon_mapping(page_url TEXT,icon_id INTEGER);
 CREATE TABLE favicon_bitmaps(icon_id INTEGER,width INTEGER,image_data BLOB);
 CREATE TABLE large_file(padding BLOB);INSERT INTO large_file VALUES (zeroblob(1245184));`);
  urls.forEach((url, i) => {
    db.run("INSERT INTO icon_mapping VALUES (?,?)", [url, i]);
    db.run("INSERT INTO favicon_bitmaps VALUES (?,32,?)", [i, bytes]);
  });
  const file = db.export();
  db.close();
  expect(file.length).toBeGreaterThan(1048576);
  const asset = URL.createObjectURL(new Blob([new Uint8Array(file)]));
  const signal = new AbortController().signal;
  const host = "bookmark-cache-test";
  try {
    const cached = await bookmarkIconCache(host, urls);
    const fresh = await readBookmarkIcons(asset, urls, signal);
    expect(fresh.size).toBe(2);
    await cached.update(fresh, signal);
    const reopened = await bookmarkIconCache(host, urls);
    expect(reopened.current().get(urls[0]!)).toBe(icon);
    await reopened.update(new Map([[urls[0]!, icon.slice(0, 52)]]), signal);
    await reopened.update(new Map(), signal);
    expect([...reopened.current().values()]).toEqual([icon, icon]);
  } finally {
    URL.revokeObjectURL(asset);
    localStorage.removeItem(`t3code:bookmark-icons:v1:${host}`);
  }
});

it("keeps overflow bookmarks accessible and opens only the chosen URL", async () => {
  const entries = chromeBookmarks(
    JSON.stringify({
      roots: {
        bookmark_bar: {
          children: [
            { type: "url", name: "", url: "https://icon.test" },
            { type: "url", name: "Documentation", url: "https://docs.test/start" },
          ],
        },
      },
    }),
  );
  expect(entries[0]?.iconOnly).toBe(true);
  const onOpen = vi.fn();
  await using screen = await render(
    <div style={{ width: 1 }}>
      <BrowserBookmarks entries={entries} thread={TEST_THREAD_REF} onOpen={onOpen} />
    </div>,
  );
  await screen.getByRole("button", { name: "More bookmarks" }).click();
  expect(onOpen).not.toHaveBeenCalled();
  await page.getByRole("menuitem", { name: "Documentation" }).click();
  expect(onOpen).toHaveBeenCalledExactlyOnceWith("https://docs.test/start");
});

it("saves machine shortcuts across tabs and edits or removes them without navigating", async () => {
  const key = "t3code:browser-machines:v1";
  const onOpen = vi.fn();
  const viewMachines = () => <BrowserMachines onOpen={onOpen} disabled={false} />;
  localStorage.removeItem(key);
  try {
    await using screen = await render(viewMachines());
    const click = (name: string) => screen.getByRole("button", { name, exact: true }).click();
    await click("Add machine");
    await screen.getByLabelText("Name").fill("Office");
    const address = screen.getByLabelText("Address");
    await address.fill("javascript:alert(1)");
    await click("Save");
    await expect.element(screen.getByRole("alert")).toBeVisible();
    await address.fill("https://user:secret@example.test");
    await click("Save");
    await expect.element(screen.getByRole("alert")).toBeVisible();
    await address.fill("office.test:8443");
    await click("Save");
    await screen.rerender(null);
    await screen.rerender(viewMachines());
    expect(onOpen).not.toHaveBeenCalled();
    await click("Office");
    expect(onOpen).toHaveBeenCalledExactlyOnceWith("https://office.test:8443/");
    await click("Edit Office");
    await screen.getByLabelText("Name").fill("Work");
    await click("Save");
    await click("Edit Work");
    await click("Remove");
    await screen.rerender(null);
    await screen.rerender(viewMachines());
    expect(screen.getByRole("button", { name: "Work" }).elements()).toHaveLength(0);
    expect(onOpen).toHaveBeenCalledTimes(1);
  } finally {
    localStorage.removeItem(key);
  }
});

it("shows just Machines below the desktop toolbar and navigates in the current tab", async () => {
  setup();
  mocks.idleDesktopTab = true;
  mocks.idleDesktopOverlay = true;
  const key = "t3code:browser-machines:v1";
  localStorage.setItem(key, JSON.stringify([{ name: "Lab", address: "https://lab.test/" }]));
  try {
    await using screen = await render(<ToastProvider>{view()}</ToastProvider>);
    await expect.element(screen.getByRole("heading", { name: "Machines" })).toBeVisible();
    expect(
      screen.getByText(/^(No preview yet|Local servers|Recently used)$/).elements(),
    ).toHaveLength(0);
    expect(mocks.navigate).not.toHaveBeenCalled();
    await screen.getByRole("button", { name: "Lab", exact: true }).click();
    await vi.waitFor(() =>
      expect(mocks.navigate).toHaveBeenCalledExactlyOnceWith(
        TEST_RUNTIME_TAB_ID,
        "https://lab.test/",
      ),
    );
  } finally {
    localStorage.removeItem(key);
  }
});

function TabWithToolbar() {
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  return (
    <ToastProvider>
      <div ref={setHost} data-browser-import-slot />
      <BrowserImportTarget.Provider value={host}>{view()}</BrowserImportTarget.Provider>
    </ToastProvider>
  );
}

it("keeps a single Import button in the local toolbar on blank and loaded tabs", async () => {
  const local = TEST_THREAD_REF.environmentId;
  for (const [primaryEnvironmentId, serverTab, blank, offered] of [
    [local, false, true, 1],
    [local, false, false, 1],
    ["another", false, true, 0],
    [local, true, true, 0],
    [local, true, false, 0],
  ] as const) {
    setup();
    mocks.primaryEnvironmentId = primaryEnvironmentId;
    mocks.idleDesktopOverlay = blank;
    mocks.idleServerTab = blank && serverTab;
    mocks.idleDesktopTab = blank && !serverTab;
    mocks.streamedServerTab = !blank && serverTab;
    await using screen = await render(<TabWithToolbar />);
    if (blank)
      await expect.element(screen.getByRole("heading", { name: "Machines" })).toBeVisible();
    const buttons = screen.getByRole("button", { name: "Import", exact: true }).elements();
    expect(buttons).toHaveLength(offered);
    if (offered) expect(buttons[0]?.closest("[data-browser-import-slot]")).not.toBeNull();
    expect(screen.getByText(/Chrome · Favorites/).elements()).toHaveLength(0);
  }
});

describe("PreviewView", () => {
  const savedCapture = (kind: "screenshot" | "recording", sizeBytes = 3) => {
    const artifact =
      kind === "screenshot"
        ? { id: "shot", path: "/artifacts/shot.png", mimeType: "image/png", sizeBytes }
        : { id: "clip", path: "/artifacts/clip.webm", mimeType: "video/webm", sizeBytes };
    if (kind === "recording") {
      mocks.recordingRuntimeTabId = TEST_RUNTIME_TAB_ID;
      mocks.stopBrowserRecording.mockResolvedValue(artifact);
    } else {
      mocks.captureScreenshot.mockResolvedValue(artifact);
    }
    return artifact;
  };

  const renderWithComposer = (handle: Partial<ChatComposerHandle>) =>
    render(
      <ComposerHandleContext value={{ current: handle as ChatComposerHandle }}>
        <ToastProvider timeout={0}>{view()}</ToastProvider>
      </ComposerHandleContext>,
    );

  it.each([
    { kind: "screenshot", capture: "Capture screenshot", saved: "Screenshot saved" },
  ] as const)("stages a saved $kind in its chat from Attach to chat", async (capture) => {
    setup();
    const artifact = savedCapture(capture.kind);
    const attachFilesToThread = vi.fn(async (_threadRef: unknown, _files: File[]) => true);
    const attachmentLimitFor = vi.fn(() => ({ maxBytes: 1024, indirectRoute: null }));
    await using _screen = await renderWithComposer({ attachFilesToThread, attachmentLimitFor });
    await userEvent.click(page.getByRole("button", { name: capture.capture }));
    await expect.element(page.getByText(capture.saved)).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Copy path" })).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Copy image" })).not.toBeInTheDocument();
    await userEvent.click(page.getByRole("button", { name: "Attach to chat" }));

    await vi.waitFor(() => expect(attachFilesToThread).toHaveBeenCalledOnce());
    expect(attachmentLimitFor).toHaveBeenCalledWith(TEST_THREAD_REF, {
      name: artifact.path.slice(11),
      type: artifact.mimeType,
    });
    expect(mocks.readArtifact).toHaveBeenCalledWith(artifact.id, 1024);
    const [threadRef, [file]] = attachFilesToThread.mock.calls[0]!;
    expect(threadRef).toBe(TEST_THREAD_REF);
    expect(file).toMatchObject({ name: artifact.path.slice(11), type: artifact.mimeType, size: 3 });

    attachmentLimitFor.mockReturnValue(null as never);
    await userEvent.click(page.getByRole("button", { name: "Attach to chat" }));
    await expect
      .element(page.getByText("Open the chat this capture came from and try again."))
      .toBeVisible();
    expect(mocks.readArtifact).toHaveBeenCalledOnce();
  });

  it("disables Float preview over chat on an idle server tab until a page loads", async () => {
    setup();
    mocks.idleServerTab = true;
    await using screen = await render(view());
    await expect
      .element(page.getByRole("button", { name: "Float preview over chat" }))
      .toBeDisabled();

    mocks.idleServerTab = false;
    mocks.streamedServerTab = true;
    await screen.rerender(view());
    await expect
      .element(page.getByRole("button", { name: "Float preview over chat" }))
      .toBeEnabled();
  });

  it("keeps Stop recording enabled when the recorded page fails", async () => {
    setup();
    mocks.unreachableDesktopOverlay = true;
    mocks.recordingRuntimeTabId = TEST_RUNTIME_TAB_ID;
    mocks.recordingTabIds = new Set([TEST_RUNTIME_TAB_ID]);
    await using _screen = await render(view());

    await expect.element(page.getByRole("button", { name: "Stop recording" })).toBeEnabled();
  });
});
