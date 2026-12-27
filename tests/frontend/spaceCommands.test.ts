// Pulls the things to type out of a space memo (`src/spaceCommands.ts`).
import { describe, expect, test } from "bun:test";
import { commandsIn } from "../../src/spaceCommands";

describe("commandsIn", () => {
  test("takes shell fences and unnamed fences, without the trailing newline", () => {
    const md = "# deploy\n\n```sh\nbun run build\nbun run deploy\n```\n\ntext\n\n```\nls -la\n```\n";
    expect(commandsIn(md)).toEqual([
      { lang: "sh", text: "bun run build\nbun run deploy" },
      { lang: "", text: "ls -la" },
    ]);
  });

  test("leaves out code that is not for a shell", () => {
    expect(commandsIn("```ts\nconst a = 1;\n```\n```json\n{}\n```")).toEqual([]);
  });

  test("console examples: only the $ lines, without the $", () => {
    expect(commandsIn("```console\n$ git status\nOn branch main\n$ git push\n```")).toEqual([{ lang: "console", text: "git status\ngit push" }]);
  });

  test("tildes, longer fences, CRLF and PowerShell", () => {
    expect(commandsIn("~~~pwsh\r\nGet-ChildItem\r\n~~~\r\n````bash\necho '```'\n````")).toEqual([
      { lang: "pwsh", text: "Get-ChildItem" },
      { lang: "bash", text: "echo '```'" },
    ]);
  });

  test("an unclosed fence runs to the end; an empty one is nothing", () => {
    expect(commandsIn("```sh\n```\n```sh\nmake")).toEqual([{ lang: "sh", text: "make" }]);
  });
});
