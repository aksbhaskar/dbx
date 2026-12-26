// @vitest-environment happy-dom
import { createApp, h, ref, type App } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ listDatabases: vi.fn(), listSchemas: vi.fn(), listTables: vi.fn() }));
vi.mock("@/lib/backend/api", () => api);
const readProfile = vi.hoisted(() => vi.fn());
vi.mock("@/lib/backend/tauriRuntime", () => ({ isTauriRuntime: () => true }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: async () => "selection.json" }));
vi.mock("@tauri-apps/plugin-fs", () => ({ readTextFile: readProfile }));
vi.mock("@/stores/connectionStore", () => ({
  useConnectionStore: () => ({ ensureConnected: vi.fn(), getConfig: () => ({ db_type: "postgres" }) }),
}));
vi.mock("@/composables/useToast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("vue-i18n", () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock("@/components/ui/dialog", () => ({
  Dialog: "div", DialogContent: "div", DialogHeader: "div", DialogFooter: "div", DialogDescription: "p", DialogTitle: "h2",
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
  let app: App;
  let host: HTMLElement;
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  const boxes = (section: number) => [...host.querySelectorAll("section")[section]!.querySelectorAll<HTMLInputElement>("input[type=checkbox]")];
  const next = () => [...host.querySelectorAll("button")].find((button) => button.textContent === "dataDictionary.next")!;

  beforeEach(async () => {
    connection.value = "pg";
    api.listDatabases.mockResolvedValue([{ name: "a" }, { name: "b" }, { name: "c" }]);
    api.listSchemas.mockResolvedValue(["public"]);
    host = document.createElement("div");
    document.body.appendChild(host);
    app = createApp({ render: () => h(DataDictionaryDialog, { open: true, prefillConnectionId: connection.value, prefillDatabase: "a" }) });
    app.mount(host);
    await settle();
    api.listSchemas.mockClear();
  });

  afterEach(() => {
    app.unmount();
    host.remove();
    vi.resetAllMocks();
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
    expect(api.listSchemas.mock.calls).toEqual([["pg", "a"], ["other", "a"]]);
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
    api.listTables.mockResolvedValue([{ name: "table", table_type: "TABLE" }, { name: "view", table_type: "VIEW" }]);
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
});
