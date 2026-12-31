import { describe, expect, test } from "bun:test";
import { i18n } from "../../src/i18n";
import { chosenText, pausedText } from "../../src/memoryPanel";
import { planView } from "../../src/planPanel";
import { PREVIEWS } from "../../src/planPreview";

const quiet = { state: "", message: "" };

describe("pausedText", () => {
  test("another account is told it is not its memory, whatever the health says", () => {
    const other = i18n.t("settings.memory.paused_other");
    expect(pausedText("me@example.com", "test@example.com", quiet)).toBe(other);
    expect(pausedText("me@example.com", "test@example.com", { state: "syncing", message: "" })).toBe(other);
    expect(pausedText("me@example.com", null, quiet)).toBe(other);
  });

  test("the same account is told how to go on, and why it did not by itself", () => {
    const paused = i18n.t("settings.memory.paused");
    expect(pausedText("me@example.com", "Me@Example.com", quiet)).toBe(paused);
    expect(pausedText("me@example.com", "me@example.com", { state: "problem", message: "CANNOT_RESUME" })).toBe(paused);
    expect(pausedText("me@example.com", "me@example.com", { state: "syncing", message: "" })).toBe(i18n.t("settings.memory.syncing"));
    expect(pausedText("me@example.com", "me@example.com", { state: "problem", message: "cannot reach the server" })).toBe(i18n.t("settings.memory.failed"));
  });
});

test("each plan preview shows its own line", () => {
  expect(Object.values(PREVIEWS).map((make) => make()).map((s) => s && planView(s)?.line)).toEqual([null, "free", "paid", "granted", "lapsed"]);
});

test("the chosen projects are named by the shortest one", () => {
  expect(chosenText([])).toBe(i18n.t("settings.memory.none"));
  expect(chosenText(["dev"])).toBe("dev");
  expect(chosenText(["dev/argotty", "dev"])).toBe(i18n.t("settings.memory.chosen_more", { name: "dev", count: "1" }));
});
