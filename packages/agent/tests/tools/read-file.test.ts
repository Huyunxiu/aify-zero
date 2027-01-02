import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, test } from "vitest";

import type { AgentContext } from "../../src/agent-context";
import { loadImageDecoder } from "../../src/attachments/normalize";
import { createReadFileTool } from "../../src/tools/read-file";
import { testSandbox } from "../helpers/sandbox.js";

const tempDirs: string[] = [];

async function createTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "aify-read-file-"));
  tempDirs.push(dir);
  return dir;
}

function readTool(dir: string) {
  const agentContext = {
    sessionId: "session-1",
    projectDirs: [dir],
    primaryProjectDir: dir,
    sessionDir: dir,
    sandbox: testSandbox(dir),
  } as unknown as AgentContext;

  return createReadFileTool({ agentContext });
}

async function read(dir: string, path: string) {
  const tool = readTool(dir);
  const execute = tool.execute as unknown as (
    input: { path: string },
    options: unknown
  ) => Promise<{ output: string; code: string }>;

  return await execute({ path }, { toolCallId: "call-1", messages: [] });
}

/** A read of a line range: the caller asks for numbered lines on purpose. */
async function readRange(dir: string, path: string) {
  const tool = readTool(dir);
  const execute = tool.execute as unknown as (
    input: { path: string; offset?: number; limit?: number },
    options: unknown
  ) => Promise<{ output: string; code: string }>;

  return await execute(
    { path, offset: 1, limit: 5 },
    { toolCallId: "call-2", messages: [] }
  );
}

describe("read-file and links", () => {
  afterEach(async () => {
    await Promise.all(
      tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))
    );
  });

  test("should report a broken link as a miss, not as a tool failure", async () => {
    const dir = await createTempDir();
    await symlink(join(dir, "gone.txt"), join(dir, "broken.txt"));

    // `stat` 对坏链接会如实回报链接本身（isFile 与 isDirectory 都为 false）。
    // 工具必须把它当成「找不到文件」，而不是接着去读一个读不出来的目标。
    const result = await read(dir, "broken.txt");

    expect(result.code).toBe("error");
    expect(result.output).toContain("File not found");
  });

  test("should follow a link to a file", async () => {
    const dir = await createTempDir();
    await writeFile(join(dir, "real.txt"), "content\n", "utf-8");
    await symlink(join(dir, "real.txt"), join(dir, "link.txt"));

    const result = await read(dir, "link.txt");

    expect(result.code).toBe("ok");
    expect(result.output).toContain("content");
  });

  test("should read a SKILL.md as a skill, not as a numbered file", async () => {
    const dir = await createTempDir();
    const skillDir = join(dir, "skills", "tdd");
    await mkdir(skillDir, { recursive: true });
    await writeFile(
      join(skillDir, "SKILL.md"),
      [
        "---",
        "name: tdd",
        "description: Red, green.",
        "---",
        "# Body",
        "",
      ].join("\n")
    );
    await writeFile(join(skillDir, "run.py"), "print(1)\n");

    const result = await read(dir, "skills/tdd/SKILL.md");

    expect(result.code).toBe("ok");
    expect(result.output).toContain('<skill_content name="tdd">');
    expect(result.output).toContain("Skill directory: ");
    expect(result.output).toContain("run.py");
    expect(result.output).not.toContain("1: # Body");
  });

  test("should fall back to the paged read for a huge SKILL.md", async () => {
    const dir = await createTempDir();
    const skillDir = join(dir, "skills", "huge");
    await mkdir(skillDir, { recursive: true });
    // Long lines under the per-line cap and few enough for the line cap, so the
    // read meets the byte ceiling.
    const body = `${"x".repeat(300)}\n`.repeat(200);
    await writeFile(
      join(skillDir, "SKILL.md"),
      ["---", "name: huge", "---", body, ""].join("\n")
    );

    const result = await read(dir, "skills/huge/SKILL.md");

    expect(result.code).toBe("ok");
    expect(result.output).not.toContain("<skill_content");
    expect(result.output).toContain("Output capped at 50 KB");
  });

  test("should keep the numbered form when the caller asks for a range", async () => {
    const dir = await createTempDir();
    const skillDir = join(dir, "skills", "tdd");
    await mkdir(skillDir, { recursive: true });
    await writeFile(
      join(skillDir, "SKILL.md"),
      ["---", "name: tdd", "---", "# Body", ""].join("\n")
    );

    const result = await readRange(dir, "skills/tdd/SKILL.md");

    expect(result.output).toContain("1: ---");
  });

  test("should list SKILL.md sibling resources via Sandbox without touching host disk (POSIX and Windows paths)", async () => {
    const { createFakeSandbox } = await import("@workspace/sandbox");
    const remoteRoot = "/remote-only-workspace/app";
    const posixSkillPath = `${remoteRoot}/.agents/skills/deploy/SKILL.md`;
    const fakeSandbox = createFakeSandbox({
      cwd: remoteRoot,
      roots: [remoteRoot],
      files: {
        [posixSkillPath]:
          "---\nname: deploy\ndescription: Ship app\n---\nRun ship.sh.\n",
        [`${remoteRoot}/.agents/skills/deploy/ship.sh`]: "echo ok\n",
      },
    });
    const posixTool = createReadFileTool({
      agentContext: {
        sessionId: "session-remote",
        projectDirs: [remoteRoot],
        primaryProjectDir: remoteRoot,
        sessionDir: remoteRoot,
        sandbox: fakeSandbox,
      } as unknown as AgentContext,
    });
    const executePosix = posixTool.execute as unknown as (
      input: { path: string },
      options: unknown
    ) => Promise<{ output: string; code: string }>;
    const posixResult = await executePosix(
      { path: posixSkillPath },
      { toolCallId: "call-remote-posix", messages: [] }
    );

    // Also prove Windows path semantics work on a POSIX Brain host.
    const winRoot = "C:\\work\\remote-app";
    const winSkillPath = `${winRoot}\\.agents\\skills\\win-deploy\\SKILL.md`;
    const winSkillContent =
      "---\ndescription: Ship Windows app\n---\nRun ship.ps1.\n";
    const winSandbox = {
      ...fakeSandbox,
      resolvePath: (input: string) => input,
      stat: () =>
        Promise.resolve({
          isFile: true,
          isDirectory: false,
          isSymbolicLink: false,
          size: Buffer.byteLength(winSkillContent),
          mtime: new Date(),
        }),
      readFile: () => Promise.resolve(winSkillContent),
      readFileBuffer: () =>
        Promise.resolve(new Uint8Array(Buffer.from(winSkillContent))),
      readHead: () =>
        Promise.resolve(new Uint8Array(Buffer.from(winSkillContent))),
      readdir: () =>
        Promise.resolve([
          {
            name: "SKILL.md",
            isFile: true,
            isDirectory: false,
            isSymbolicLink: false,
          },
          {
            name: "ship.ps1",
            isFile: true,
            isDirectory: false,
            isSymbolicLink: false,
          },
        ]),
    };
    const winTool = createReadFileTool({
      agentContext: {
        sessionId: "session-remote-win",
        projectDirs: [winRoot],
        primaryProjectDir: winRoot,
        sessionDir: winRoot,
        sandbox: winSandbox,
      } as unknown as AgentContext,
    });
    const executeWin = winTool.execute as unknown as (
      input: { path: string },
      options: unknown
    ) => Promise<{ output: string; code: string }>;
    const winResult = await executeWin(
      { path: winSkillPath },
      { toolCallId: "call-remote-win", messages: [] }
    );

    expect({
      posixCode: posixResult.code,
      posixHasBlock: posixResult.output.includes(
        '<skill_content name="deploy">'
      ),
      posixHasSibling: posixResult.output.includes("ship.sh"),
      winCode: winResult.code,
      winHasBlock: winResult.output.includes(
        '<skill_content name="win-deploy">'
      ),
      winHasSibling: winResult.output.includes("ship.ps1"),
      winHasDir: winResult.output.includes(
        `Skill directory: ${winRoot}\\.agents\\skills\\win-deploy`
      ),
    }).toStrictEqual({
      posixCode: "ok",
      posixHasBlock: true,
      posixHasSibling: true,
      winCode: "ok",
      winHasBlock: true,
      winHasSibling: true,
      winHasDir: true,
    });
  });
});

/** 1x1 red PNG: a valid signature, IHDR, and IDAT that `file-type` recognises. */
const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC",
  "base64"
);

/** A PNG whose IHDR declares a size but whose pixels are absent. */
function pngHeader(width: number, height: number): Buffer {
  const header = Buffer.alloc(33);
  PNG_1X1.copy(header, 0, 0, 8);
  header.writeUInt32BE(13, 8);
  header.write("IHDR", 12, "ascii");
  header.writeUInt32BE(width, 16);
  header.writeUInt32BE(height, 20);
  header.set([8, 2, 0, 0, 0], 24);
  return header;
}

function imageTool(dir: string, inputKinds: readonly string[]) {
  const agentContext = {
    sessionId: "session-1",
    projectDirs: [dir],
    primaryProjectDir: dir,
    sessionDir: dir,
    inputKinds,
    sandbox: testSandbox(dir),
  } as unknown as AgentContext;

  return createReadFileTool({ agentContext });
}

async function readImage(
  dir: string,
  path: string,
  inputKinds: readonly string[] = ["text", "image"]
) {
  const tool = imageTool(dir, inputKinds);
  const execute = tool.execute as unknown as (
    input: { path: string; offset?: number; limit?: number },
    options: unknown
  ) => Promise<Record<string, unknown>>;

  return await execute({ path }, { toolCallId: "call-1", messages: [] });
}

describe("read-file and image attachments", () => {
  afterEach(async () => {
    await Promise.all(
      tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))
    );
  });

  test("should commit the bytes once and report the size in the envelope", async () => {
    const dir = await createTempDir();
    await writeFile(join(dir, "red.png"), PNG_1X1);

    const result = await readImage(dir, "red.png");
    const attachments = result.attachments as Record<string, unknown>[];

    expect(result.code).toBe("ok");
    expect(result.output).toContain("<type>image</type>");
    // The stored copy is a normalized WebP, not the source PNG.
    expect(result.output).toContain("image/webp, 1x1 px");
    expect(attachments).toHaveLength(1);
    expect(attachments[0]).toMatchObject({
      type: "attachment",
      mediaType: "image/webp",
      width: 1,
      height: 1,
      owner: "session:session-1",
    });
  });

  test("should store the bytes under their digest and leave one object after a second read", async () => {
    const dir = await createTempDir();
    await writeFile(join(dir, "red.png"), PNG_1X1);

    const result = await readImage(dir, "red.png");
    const [attachment] = result.attachments as {
      sha256: string;
      bytes: number;
    }[];
    const sha = attachment?.sha256 ?? "";
    const stored = await readFile(join(dir, "attachments", sha));

    await readImage(dir, "red.png");

    expect(stored.byteLength).toBe(attachment?.bytes);
    await expect(readdir(join(dir, "attachments"))).resolves.toStrictEqual([
      sha,
    ]);
  });

  test("should refuse an image when the route takes no image input", async () => {
    const dir = await createTempDir();
    await writeFile(join(dir, "red.png"), PNG_1X1);

    await expect(readImage(dir, "red.png", ["text"])).rejects.toThrow(
      /does not accept image input/u
    );

    // The refusal comes before the bytes are read, so nothing is stored.
    await expect(readdir(join(dir, "attachments"))).rejects.toThrow(/ENOENT/u);
  });

  test("should normalize a large photo and name the source size", async () => {
    const dir = await createTempDir();
    const decoder = await loadImageDecoder();
    /* v8 ignore next -- the suite cannot run without a decoder. */
    if (decoder === undefined) {
      throw new Error("the decoder is required to build this fixture");
    }
    const photo = await decoder({
      create: { width: 2000, height: 2000, channels: 3, background: "#808080" },
    })
      .png()
      .toBuffer();
    await writeFile(join(dir, "photo.png"), photo);

    const result = await readImage(dir, "photo.png");
    const [attachment] = result.attachments as {
      width: number;
      height: number;
      originalDimensions: { width: number; height: number };
    }[];

    expect(result.output).toContain("downscaled from 2000x2000 px");
    expect(result.output).toContain("multiply coordinates by");
    expect(attachment?.originalDimensions).toStrictEqual({
      width: 2000,
      height: 2000,
    });
    expect(
      (attachment?.width ?? 0) * (attachment?.height ?? 0)
    ).toBeLessThanOrEqual(1_152_000);
  });

  test("should refuse an image the decoder cannot read and name the fix", async () => {
    const dir = await createTempDir();
    // A PNG signature with no image behind it: the header parses, the pixels do not.
    await writeFile(
      join(dir, "broken.png"),
      Buffer.concat([pngHeader(10, 10), Buffer.alloc(8)])
    );

    await expect(readImage(dir, "broken.png")).rejects.toThrow(
      /do not decode as an image/u
    );
  });

  test("should say that offset and limit do not page an image", async () => {
    const dir = await createTempDir();
    await writeFile(join(dir, "red.png"), PNG_1X1);

    const paged = await readImage(dir, "red.png");
    expect(paged.output).not.toContain("apply to text files only");

    const tool = imageTool(dir, ["text", "image"]);
    const execute = tool.execute as unknown as (
      input: { path: string; offset: number },
      options: unknown
    ) => Promise<{ output: string }>;
    const result = await execute(
      { path: "red.png", offset: 2 },
      { toolCallId: "call-1", messages: [] }
    );
    expect(result.output).toContain(
      "offset and limit apply to text files only"
    );
  });

  test("should give the model the envelope and the image together", async () => {
    const dir = await createTempDir();
    await writeFile(join(dir, "red.png"), PNG_1X1);

    const tool = imageTool(dir, ["text", "image"]);
    const execute = tool.execute as unknown as (
      input: { path: string },
      options: unknown
    ) => Promise<Record<string, unknown>>;
    const output = await execute(
      { path: "red.png" },
      { toolCallId: "call-1", messages: [] }
    );
    const toModelOutput = tool.toModelOutput as unknown as (input: {
      output: Record<string, unknown>;
    }) => Promise<{
      type: string;
      value: { type: string; text?: string; mediaType?: string }[];
    }>;

    const model = await toModelOutput({ output });

    expect(model.type).toBe("content");
    expect(model.value.map((part) => part.type)).toStrictEqual([
      "text",
      "file",
    ]);
    expect(model.value[1]?.mediaType).toBe("image/webp");
  });

  test("should convert an input format the harness does not store", async () => {
    const dir = await createTempDir();
    const decoder = await loadImageDecoder();
    /* v8 ignore next -- the suite cannot run without a decoder. */
    if (decoder === undefined) {
      throw new Error("the decoder is required to build this fixture");
    }
    const tiff = await decoder({
      create: { width: 64, height: 32, channels: 3, background: "#224466" },
    })
      .tiff()
      .toBuffer();
    await writeFile(join(dir, "scan.tiff"), tiff);

    const result = await readImage(dir, "scan.tiff");
    const [attachment] = result.attachments as { mediaType: string }[];

    expect(result.code).toBe("ok");
    expect(result.output).toContain("image/webp, 64x32 px");
    expect(attachment?.mediaType).toBe("image/webp");
  });

  test("should keep a PDF as an attachment without a size", async () => {
    const dir = await createTempDir();
    const pdf = Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\n", "ascii");
    await writeFile(join(dir, "doc.pdf"), pdf);

    const result = await readImage(dir, "doc.pdf", ["text", "image", "pdf"]);
    const attachments = result.attachments as Record<string, unknown>[];

    expect(result.output).toContain("<type>file</type>");
    expect(result.output).toContain("application/pdf");
    expect(attachments[0]).not.toHaveProperty("width");
  });

  test("should read the region the model names", async () => {
    const dir = await createTempDir();
    const decoder = await loadImageDecoder();
    /* v8 ignore next -- the suite cannot run without a decoder. */
    if (decoder === undefined) {
      throw new Error("the decoder is required to build this fixture");
    }
    const source = await decoder({
      create: { width: 800, height: 400, channels: 3, background: "#336699" },
    })
      .png()
      .toBuffer();
    await writeFile(join(dir, "screen.png"), source);

    const tool = imageTool(dir, ["text", "image"]);
    const execute = tool.execute as unknown as (
      input: {
        path: string;
        region: { x: number; y: number; width: number; height: number };
      },
      options: unknown
    ) => Promise<{
      output: string;
      metadata: Record<string, unknown>;
      attachments: Record<string, unknown>[];
    }>;
    const result = await execute(
      { path: "screen.png", region: { x: 0, y: 0, width: 0.5, height: 0.5 } },
      { toolCallId: "call-1", messages: [] }
    );

    expect(result.output).toContain("region 0,0,0.5,0.5 of 800x400");
    expect(result.output).toContain("source box x 0-400, y 0-200");
    expect(result.metadata.region).toStrictEqual({
      x: 0,
      y: 0,
      width: 0.5,
      height: 0.5,
    });
    expect(result.attachments[0]).toMatchObject({ width: 400, height: 200 });
  });

  test("should refuse a region that leaves the image", async () => {
    const dir = await createTempDir();
    await writeFile(join(dir, "red.png"), PNG_1X1);

    const tool = imageTool(dir, ["text", "image"]);
    const schema = tool.inputSchema as {
      safeParse: (value: unknown) => { success: boolean };
    };

    expect(
      schema.safeParse({
        path: "red.png",
        region: { x: 0.5, y: 0, width: 0.75, height: 1 },
      }).success
    ).toBeFalsy();
    expect(
      schema.safeParse({
        path: "red.png",
        region: { x: 0, y: 0, width: 0.5, height: 0.5 },
      }).success
    ).toBeTruthy();
  });

  test("should ignore a region on a document", async () => {
    const dir = await createTempDir();
    const pdf = Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\n", "ascii");
    await writeFile(join(dir, "doc.pdf"), pdf);

    const tool = imageTool(dir, ["text", "image", "pdf"]);
    const execute = tool.execute as unknown as (
      input: {
        path: string;
        region: { x: number; y: number; width: number; height: number };
      },
      options: unknown
    ) => Promise<{ metadata: Record<string, unknown> }>;
    const result = await execute(
      { path: "doc.pdf", region: { x: 0, y: 0, width: 0.5, height: 0.5 } },
      { toolCallId: "call-1", messages: [] }
    );

    expect(result.metadata).not.toHaveProperty("region");
  });

  test("should say how to place a coordinate when the crop is still reduced", async () => {
    const dir = await createTempDir();
    const decoder = await loadImageDecoder();
    /* v8 ignore next -- the suite cannot run without a decoder. */
    if (decoder === undefined) {
      throw new Error("the decoder is required to build this fixture");
    }
    const source = await decoder({
      create: { width: 4000, height: 4000, channels: 3, background: "#445566" },
    })
      .png()
      .toBuffer();
    await writeFile(join(dir, "big.png"), source);

    const tool = imageTool(dir, ["text", "image"]);
    const execute = tool.execute as unknown as (
      input: {
        path: string;
        region: { x: number; y: number; width: number; height: number };
      },
      options: unknown
    ) => Promise<{ output: string }>;
    const result = await execute(
      { path: "big.png", region: { x: 0, y: 0, width: 0.5, height: 0.5 } },
      { toolCallId: "call-1", messages: [] }
    );

    expect(result.output).toContain("source box x 0-2000, y 0-2000");
    expect(result.output).toContain("multiply coordinates by");
    expect(result.output).toContain("add the box origin (0, 0)");
  });

  test("should say that a region applies to images only", async () => {
    const dir = await createTempDir();
    await writeFile(join(dir, "notes.txt"), "hello\n");
    const pdf = Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\n", "ascii");
    await writeFile(join(dir, "doc.pdf"), pdf);

    const tool = imageTool(dir, ["text", "image", "pdf"]);
    const execute = tool.execute as unknown as (
      input: {
        path: string;
        region: { x: number; y: number; width: number; height: number };
      },
      options: unknown
    ) => Promise<{ output: string }>;
    const region = { x: 0, y: 0, width: 0.5, height: 0.5 };

    const text = await execute(
      { path: "notes.txt", region },
      { toolCallId: "call-1", messages: [] }
    );
    const document = await execute(
      { path: "doc.pdf", region },
      { toolCallId: "call-2", messages: [] }
    );

    expect(text.output).toContain("region applies to images only");
    expect(document.output).toContain("region applies to images only");
  });
});
