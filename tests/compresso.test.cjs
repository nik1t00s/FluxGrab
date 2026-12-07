const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path"),
  net = require("node:net");
const cp = require("node:child_process");
const { EventEmitter } = require("node:events");
const { supported, sendToCompresso } = require("../desktop/compresso.cjs");
test("only supported media and existing files can be sent", async () => {
  assert(supported.test("VIDEO.MP4"));
  assert(!supported.test("audio.mp3"));
  assert(!supported.test("video.mp4.exe"));
  await assert.rejects(
    sendToCompresso({
      file: path.resolve("missing.mp4"),
      executable: process.execPath,
    }),
  );
});
test("acknowledged handoff uses argument array and reports rejection/timeouts", async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "fluxgrab-handoff-unit-"));
  const original = cp.spawn;
  try {
    const file = path.join(temp, "запись & имя.mp4");
    fs.writeFileSync(file, "fixture");
    let ack = true;
    cp.spawn = (exe, args, options) => {
      assert.equal(exe, process.execPath);
      assert.equal(args[0], "--import-file=" + file);
      assert(!options.shell);
      assert.equal(options.env.ELECTRON_RUN_AS_NODE, undefined);
      if (ack !== null) {
        const socket = net.createConnection(args[1].slice(15));
        socket.on("error", () => {});
        socket.on("connect", () =>
          socket.end(
            JSON.stringify({ file, ok: ack, error: "Не поддерживается" }) +
              "\n",
          ),
        );
      }
      const child = new EventEmitter();
      child.unref = () => {};
      return child;
    };
    assert.equal(
      await sendToCompresso({ file, executable: process.execPath }),
      true,
    );
    ack = false;
    await assert.rejects(
      sendToCompresso({ file, executable: process.execPath }),
      /Не поддерживается/,
    );
    ack = null;
    await assert.rejects(
      sendToCompresso({ file, executable: process.execPath, timeout: 50 }),
      /не подтвердил/,
    );
  } finally {
    cp.spawn = original;
    assert(path.resolve(temp).startsWith(path.resolve(os.tmpdir()) + path.sep));
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
