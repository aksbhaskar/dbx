// @vitest-environment happy-dom
import { createApp, h, ref, type App } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  listDatabases: vi.fn(),
  listSchemas: vi.fn(),
  listTables: vi.fn(),
  collectDocsSnapshot: async () => ({ tables: [], warnings: [] }),
  loadDocsAnnotations: async () => ({}),
  applyDocsAnnotations: async (_id: string, snapshot: unknown) => snapshot,
}));
vi.mock("@/lib/backend/api", () => api);
const readProfile = vi.hoisted(() => vi.fn());
const choosePath = vi.hoisted(() => vi.fn());
const startExport = vi.hoisted(() => vi.fn());
vi.mock("@/lib/docs/dataDictionaryExportTask", () => ({ startDataDictionaryExport: startExport, hasActiveDictionaryExport: () => false }));
vi.mock("@/lib/docs/dataDictionaryPdf", () => ({ buildDataDictionaryPdf: () => new Uint8Array() }));
vi.mock("@/lib/backend/tauriRuntime", () => ({ isTauriRuntime: () => true }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: async () => "selection.json", save: choosePath }));
vi.mock("@tauri-apps/plugin-fs", () => ({ readTextFile: readProfile }));
vi.mock("@/stores/connectionStore", () => ({
  useConnectionStore: () => ({ ensureConnected: vi.fn(), getConfig: () => ({ db_type: "postgres" }) }),
}));
vi.mock("@/composables/useToast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("vue-i18n", () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock("@/components/ui/dialog", () => ({
  Dialog: "div",
  DialogContent: "div",
  DialogHeader: "div",
  DialogFooter: "div",
  DialogDescription: "p",
  DialogTitle: "h2",
}));
vi.mock("@/components/ui/button", () => ({ Button: "button" }));

import DataDictionaryDialog from "@/components/docs/DataDictionaryDialog.vue";

function defer<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("DataDictionaryDialog catalog requests", () => {
  const connection = ref("pg");
  const mounted = ref(true);
  let app: App;
  let host: HTMLElement;
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  const boxes = (section: number) => [...host.querySelectorAll("section")[section]!.querySelectorAll<HTMLInputElement>("input[type=checkbox]")];
  const button = (key: string) => [...host.querySelectorAll("button")].find((item) => item.textContent === `dataDictionary.${key}`)!;
  const next = () => button("next");
  const overwrite = () => host.querySelectorAll<HTMLInputElement>("input[type=checkbox]")[1]!;

  async function showFileOptions() {
    // The picker tests do not need a PDF iframe.
    vi.spyOn(URL, "createObjectURL").mockReturnValue("");
    api.listTables.mockResolvedValue([{ name: connection.value, table_type: "TABLE" }]);
    for (let step = 0; step < 4; step++) {
      next().click();
      await settle();
    }
    expect(button("start").disabled).toBe(false);
  }

  beforeEach(async () => {
    mounted.value = true;
    connection.value = "pg";
    api.listDatabases.mockResolvedValue([{ name: "a" }, { name: "b" }, { name: "c" }]);
    api.listSchemas.mockResolvedValue(["public"]);
    host = document.createElement("div");
    document.body.appendChild(host);
    app = createApp({ render: () => (mounted.value ? h(DataDictionaryDialog, { open: true, prefillConnectionId: connection.value, prefillDatabase: "a" }) : null) });
    app.mount(host);
    await settle();
    api.listSchemas.mockClear();
  });

  afterEach(() => {
    app.unmount();
    host.remove();
    vi.resetAllMocks();
    vi.restoreAllMocks();
  });

  it("stops an obsolete scan and keeps the latest schema list", async () => {
    const first = defer<string[]>();
    api.listSchemas.mockReturnValueOnce(first.promise);
    boxes(0)[1]!.click();
    boxes(0)[2]!.click();
    await settle();
    first.resolve(["stale"]);
    await settle();
    expect(api.listSchemas.mock.calls.map(([, database]) => database)).toEqual(["a", "a", "b", "c"]);
    expect(boxes(1).map((input) => input.closest("label")!.textContent)).toEqual(["a.public", "b.public", "c.public"]);
  });

  it("starts fresh if the open dialog moves to another connection", async () => {
    const old = defer<string[]>();
    api.listSchemas.mockReturnValueOnce(old.promise);
    boxes(0)[1]!.click();
    connection.value = "other";
    await settle();
    old.resolve(["stale"]);
    await settle();
    expect(api.listSchemas.mock.calls).toEqual([
      ["pg", "a"],
      ["other", "a"],
    ]);
    expect(boxes(1).map((input) => input.closest("label")!.textContent)).toEqual(["a.public"]);
  });

  it("keeps edits made during a reload and blocks Next until the selection is ready", async () => {
    const pending = defer<string[]>();
    api.listSchemas.mockReturnValueOnce(pending.promise);
    boxes(0)[1]!.click();
    await settle();
    expect(next().disabled).toBe(true);
    boxes(1)[0]!.click();
    pending.resolve(["public"]);
    await settle();
    expect(boxes(1).map((input) => input.checked)).toEqual([false, false]);
    expect(next().disabled).toBe(true);
    boxes(1)[1]!.click();
    await settle();
    expect(next().disabled).toBe(false);
  });

  it("blocks a partial schema selection until a successful reload", async () => {
    api.listSchemas.mockResolvedValueOnce(["partial"]).mockRejectedValueOnce(new Error("disconnected"));
    boxes(0)[1]!.click();
    await settle();
    expect(host.textContent).toContain("dataDictionary.loadFailed");
    expect(host.textContent).not.toContain("a.partial");
    expect(next().disabled).toBe(true);
    boxes(0)[1]!.click();
    await settle();
    expect(host.textContent).not.toContain("dataDictionary.loadFailed");
    expect(next().disabled).toBe(false);
  });

  it("preserves a saved profile's order when Next refreshes the table list", async () => {
    const databases = ["a", "b"];
    const schemas = databases.map((database) => ({ database, name: "public" }));
    const objects = ["b", "a"].map((database) => ({ database, schema: "public", name: "view" }));
    readProfile.mockResolvedValue(JSON.stringify({ version: 1, databases, schemas, objects, layout: {}, fileName: "" }));
    api.listTables.mockResolvedValue([
      { name: "table", table_type: "TABLE" },
      { name: "view", table_type: "VIEW" },
    ]);
    [...host.querySelectorAll("button")].find((button) => button.textContent === "dataDictionary.loadProfile")!.click();
    await vi.waitFor(() => expect(boxes(1)).toHaveLength(2));
    next().click();
    await settle();
    const selected = [...host.querySelectorAll("section")[1]!.querySelectorAll("div > span")];
    expect(selected.map((item) => item.textContent)).toEqual(["b.public.view", "a.public.view"]);
  });

  it("does not advance when the schema selection changes during a table read", async () => {
    const pending = defer<{ name: string; table_type: string }[]>();
    api.listTables.mockReturnValueOnce(pending.promise);
    next().click();
    await settle();
    expect(api.listTables).toHaveBeenCalledTimes(1);
    boxes(1)[0]!.click();
    pending.resolve([{ name: "old", table_type: "TABLE" }]);
    await settle();
    expect(host.textContent).toContain("dataDictionary.schemasHeading");
    expect(next().disabled).toBe(true);
  });

  it("keeps the last complete selection when a failed profile interrupts a reload", async () => {
    const pending = defer<string[]>();
    api.listSchemas.mockReturnValueOnce(pending.promise).mockRejectedValueOnce(new Error("offline"));
    boxes(0)[1]!.click();
    readProfile.mockResolvedValue(JSON.stringify({ version: 1, databases: ["b"], objects: [], layout: {}, fileName: "" }));
    button("loadProfile").click();
    await vi.waitFor(() => expect(host.textContent).toContain("dataDictionary.loadFailed"));
    pending.resolve(["stale"]);
    await settle();
    expect(boxes(0).map((input) => input.checked)).toEqual([true, false, false]);
    expect(boxes(1).map((input) => input.closest("label")!.textContent)).toEqual(["a.public"]);
    expect(next().disabled).toBe(false);
  });

  it("ignores an old path even after another connection has a valid selection and a pending save", async () => {
    const old = defer<string>();
    const current = defer<string>();
    choosePath.mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise);
    startExport.mockReturnValue(true);
    await showFileOptions();
    overwrite().click();
    button("start").click();
    await vi.waitFor(() => expect(choosePath).toHaveBeenCalledTimes(1));
    connection.value = "other";
    await settle();
    await showFileOptions();
    overwrite().click();
    button("start").click();
    await vi.waitFor(() => expect(choosePath).toHaveBeenCalledTimes(2));
    old.resolve("old.pdf");
    await settle();
    expect(startExport).not.toHaveBeenCalled();
    expect(button("exporting").disabled).toBe(true);
    current.resolve("current.pdf");
    await settle();
    expect(startExport).toHaveBeenCalledTimes(1);
    expect(startExport.mock.calls[0]![0]).toMatchObject({ connectionId: "other", objects: [{ name: "other" }], outputPath: "current.pdf", overwrite: false });
  });

  it("ignores a save path returned after the dialog unmounts", async () => {
    const pending = defer<string>();
    choosePath.mockReturnValueOnce(pending.promise);
    await showFileOptions();
    button("start").click();
    await vi.waitFor(() => expect(choosePath).toHaveBeenCalledTimes(1));
    mounted.value = false;
    await settle();
    pending.resolve("stale.pdf");
    await settle();
    expect(startExport).not.toHaveBeenCalled();
  });

  it("requires a fresh picker after overwrite consent changes", async () => {
    const pending = defer<string>();
    choosePath.mockReturnValueOnce(pending.promise);
    await showFileOptions();
    button("start").click();
    await vi.waitFor(() => expect(choosePath).toHaveBeenCalledTimes(1));
    overwrite().click();
    pending.resolve("stale.pdf");
    await settle();
    expect(startExport).not.toHaveBeenCalled();
    expect(button("start").disabled).toBe(false);
  });
});
