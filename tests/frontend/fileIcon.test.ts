// The icons of the tree rows (`src/fileIcon.ts`).
import { describe, expect, test } from "bun:test";
import { fileIcon, folderIcon } from "../../src/fileIcon";

describe("fileIcon", () => {
  test("by extension, case ignored, the last dot wins", () => {
    expect(fileIcon("notes/deploy.md")).toBe("");
    expect(fileIcon("Shot.PNG")).toBe("");
    expect(fileIcon("backup.tar.gz")).toBe("");
    expect(fileIcon("run.sh")).toBe("");
    expect(fileIcon("src/main.rs")).toBe("");
  });
  test("unknown, no extension and dotfiles are a plain page", () => {
    expect(fileIcon("blob.bin")).toBe("");
    expect(fileIcon("README")).toBe("");
    expect(fileIcon(".gitignore")).toBe("");
    expect(fileIcon("Makefile")).toBe("");
  });
  test("folders open and closed", () => {
    expect(folderIcon(true)).not.toBe(folderIcon(false));
  });
});
