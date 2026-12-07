const { test, expect, _electron: electron } = require("@playwright/test");
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os"),
  net = require("node:net");
const { spawn, execFileSync } = require("node:child_process");
const readline = require("node:readline");
const { randomUUID } = require("node:crypto");
const root = path.resolve(__dirname, "../..");
const compresso =
  process.env.COMPRESSO_EXECUTABLE ||
  path.resolve(root, "../Compresso/dist/win-unpacked/Compresso.exe");
let temp, flux, co, page, cp, server, base, output, coProfile;
test.setTimeout(90000);
test.beforeEach(async () => {
  temp = fs.mkdtempSync(path.join(os.tmpdir(), "fluxgrab-handoff-e2e-"));
  output = path.join(temp, "downloads");
  fs.mkdirSync(output);
  const profile = path.join(temp, "flux-profile");
  fs.mkdirSync(profile);
  coProfile = path.join(temp, "compresso-profile");
  fs.mkdirSync(coProfile);
  fs.writeFileSync(
    path.join(profile, "preferences.json"),
    JSON.stringify({ output, theme: "light" }),
  );
  fs.writeFileSync(
    path.join(coProfile, "preferences.json"),
    JSON.stringify({ output: path.join(temp, "compressed"), theme: "light" }),
  );
  server = spawn(
    process.env.FLUXGRAB_TEST_PYTHON ||
      path.join(root, ".build-env/Scripts/python.exe"),
    ["-u", path.join(root, "tests/mts_fixture.py"), path.join(temp, "media")],
    { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] },
  );
  const ready = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error("Fixture timeout")), 15000);
    server.stderr.on("data", (d) => reject(Error(d.toString())));
    readline.createInterface({ input: server.stdout }).once("line", (line) => {
      clearTimeout(timer);
      resolve(JSON.parse(line));
    });
  });
  base = `http://127.0.0.1:${ready.port}`;
});
test.afterEach(async () => {
  if (flux) {
    await flux.evaluate(({dialog}) => {dialog.showMessageBox = async () => ({response:1});});
    await flux.close();
    flux = null;
  }
  if (co) {
    await co.evaluate(({dialog}) => {dialog.showMessageBox = async () => ({response:1});});
    await co.close();
    co = null;
  }
  if (server && server.exitCode === null) {
    const stopped = new Promise((r) => server.once("exit", r));
    server.stdin.end();
    await stopped;
  }
  const target = path.resolve(temp);
  if (
    !target.startsWith(path.resolve(os.tmpdir()) + path.sep) ||
    !path.basename(target).startsWith("fluxgrab-handoff-e2e-")
  )
    throw Error("Unsafe cleanup");
  function verify(p) {
    if (fs.lstatSync(p).isSymbolicLink()) throw Error("Linked cleanup");
    if (fs.statSync(p).isDirectory())
      for (const name of fs.readdirSync(p)) verify(path.join(p, name));
  }
  verify(target);
  fs.rmSync(target, { recursive: true, force: true });
});
async function openCo(extra = []) {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  co = await electron.launch({
    executablePath: compresso,
    args: [`--profile-dir=${coProfile}`, ...extra],
    env,
  });
  cp = await co.firstWindow();
  await expect(
    cp.getByRole("heading", { name: "Сжатие файлов", exact: true }),
  ).toBeVisible();
  await expect
    .poll(() =>
      cp.evaluate(async () => !!(await window.compresso.bootstrap()).health),
    )
    .toBe(true);
}
async function download(record = 105) {
  const env = {
    ...process.env,
    MTS_LINK_TEST_API: base,
    NO_PROXY: "127.0.0.1,localhost",
  };
  delete env.ELECTRON_RUN_AS_NODE;
  flux = await electron.launch({
    executablePath: process.env.FLUXGRAB_EXECUTABLE,
    args: [`--profile-dir=${path.join(temp, "flux-profile")}`],
    env,
  });
  page = await flux.firstWindow();
  await expect(
    page.getByRole("heading", {
      name: "Сохраните то, что нравится",
      exact: true,
    }),
  ).toBeVisible();
  // Redirect this isolated test window's actual child launch to the candidate and test profile.
  await flux.evaluate(
    (_electron, { executable, profile }) => {
      const childProcess = process.getBuiltinModule("node:child_process"),
        original = childProcess.spawn;
      childProcess.spawn = (exe, args, options) =>
        pathBasename(exe) === "compresso.exe"
          ? original(executable, [...args, `--profile-dir=${profile}`], options)
          : original(exe, args, options);
      function pathBasename(value) {
        return process
          .getBuiltinModule("node:path")
          .basename(value)
          .toLowerCase();
      }
    },
    { executable: compresso, profile: coProfile },
  );
  await page.evaluate(() => window.fluxgrab.bootstrap());
  await page.evaluate(
    (record) =>
      window.fluxgrab.fetch(
        `https://events.webinar.ru/record-new/${record}/fixture-private-token`,
      ),
    record,
  );
  await expect
    .poll(() =>
      page.evaluate(
        async () => (await window.fluxgrab.snapshot()).fetch.status,
      ),
    )
    .toBe("ready");
  await page.evaluate(async () => {
    const info = (await window.fluxgrab.snapshot()).info;
    await window.fluxgrab.add({
      info_id: info.id,
      mode: "record",
      format_id: null,
    });
    await window.fluxgrab.start();
  });
  await expect
    .poll(
      () =>
        page.evaluate(
          async () => (await window.fluxgrab.snapshot()).queue_status,
        ),
      { timeout: 35000 },
    )
    .toBe("completed");
  const job = await page.evaluate(
    async () => (await window.fluxgrab.snapshot()).jobs[0],
  );
  expect(job.status).toBe("success");
  await page
    .getByRole("navigation")
    .getByRole("button", { name: /Очередь/ })
    .click();
  return job;
}
test("actual result button hands off to existing session; repeats deduplicate, no auto compression and missing results reject", async () => {
  await openCo();
  const job = await download();
  const original = fs.readFileSync(job.output);
  await page
    .getByRole("button", { name: "Сжать в Compresso", exact: true })
    .click();
  await expect(
    page.getByRole("status").filter({ hasText: "Передано в Compresso" }),
  ).toBeVisible({ timeout: 25000 });
  const name = path.basename(job.output);
  await expect(cp.getByText(name, { exact: true })).toHaveCount(1);
  expect(await cp.evaluate(() => window.compresso.snapshot())).toBeNull();
  await page
    .getByRole("button", { name: "Сжать в Compresso", exact: true })
    .click();
  await expect(
    page.getByRole("status").filter({ hasText: "Передано в Compresso" }),
  ).toBeVisible();
  await expect(cp.getByText(name, { exact: true })).toHaveCount(1);
  expect(fs.readFileSync(job.output).equals(original)).toBe(true);
  const rejected = await page.evaluate(
    (id) =>
      window.fluxgrab.compress(id, 99).then(
        () => "",
        (e) => e.message,
      ),
    job.id,
  );
  expect(rejected).toContain("Готовый файл не найден");
  const docs = path.join(root, "docs/screenshots");
  fs.mkdirSync(docs, { recursive: true });
  await page.screenshot({
    path: path.join(docs, "handoff-light.png"),
    animations: "disabled",
    style: ".result-name {visibility:hidden}",
  });
  await page.getByLabel("Включить тёмную тему").click();
  await page.screenshot({
    path: path.join(docs, "handoff-dark.png"),
    animations: "disabled",
    style: ".result-name {visibility:hidden}",
  });
  fs.unlinkSync(job.output);
  await page
    .getByRole("button", { name: "Сжать в Compresso", exact: true })
    .click();
  await expect(page.getByRole("alert")).toContainText("Готовый файл не найден");
});
test("cold CLI import acknowledges receipt, keeps manual own-file input and compresses only after explicit start", async () => {
  const file = path.join(temp, "свой ролик & имя.mp4");
  fs.copyFileSync(path.join(temp, "media/ready.mp4"), file);
  const pipe = "\\\\.\\pipe\\fluxgrab-compresso-" + randomUUID();
  let resolveAck;
  const ack = new Promise((r) => (resolveAck = r));
  const sockets = [];
  const receiver = net.createServer((socket) => {
    sockets.push(socket);
    let data = "";
    socket.on("data", (chunk) => {
      data += chunk;
      if (data.includes("\n")) resolveAck(JSON.parse(data));
    });
  });
  await new Promise((r) => receiver.listen(pipe, r));
  try {
    await openCo([`--import-file=${file}`, `--import-reply=${pipe}`]);
    expect(
      await Promise.race([
        ack,
        new Promise((_, reject) =>
          setTimeout(() => reject(Error("No receipt")), 15000),
        ),
      ]),
    ).toMatchObject({ file, ok: true });
    await expect(
      cp.getByText(path.basename(file), { exact: true }),
    ).toBeVisible();
    expect(await cp.evaluate(() => window.compresso.snapshot())).toBeNull();
    await expect(
      cp.getByRole("button", { name: "Добавить файлы", exact: true }),
    ).toBeEnabled();
    await cp.getByRole("button", { name: "Сжать файлы", exact: true }).click();
    await expect
      .poll(
        () =>
          cp.evaluate(async () => (await window.compresso.snapshot())?.status),
        { timeout: 30000 },
      )
      .toBe("completed");
    const job = await cp.evaluate(() => window.compresso.snapshot());
    expect(job.items[0].status).toBe("success");
    expect(fs.existsSync(job.items[0].output)).toBe(true);
    expect(fs.existsSync(file)).toBe(true);
  } finally {
    for (const socket of sockets) socket.destroy();
    await new Promise((r) => receiver.close(r));
  }
});
test("handoff during real compression waits, preserves active job and adds after cancellation without restarting", async () => {
  await openCo();
  const downloadJob = await download();
  const long = path.join(temp, "active-work.mp4");
  execFileSync(
    "ffmpeg",
    [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "testsrc2=size=1920x1080:rate=30",
      "-t",
      "10",
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      long,
    ],
    { windowsHide: true },
  );
  const inspected = await cp.evaluate(
    (p) => window.compresso.inspect([p]),
    long,
  );
  expect(inspected.files).toHaveLength(1);
  await cp.evaluate(
    async ({ file, output }) => {
      await window.compresso.start({
        paths: [file],
        output,
        video: {
          mode: "custom",
          codec: "H.264",
          preset: "veryslow",
          resolution: "original",
          crf: 24,
          keep_audio: true,
          limit_mb: 0,
        },
        image: {
          quality: 82,
          max_dimension: 0,
          convert_to_jpg: true,
          keep_metadata: false,
        },
      });
    },
    { file: long, output: path.join(temp, "compressed") },
  );
  const active = await cp.evaluate(() => window.compresso.snapshot());
  expect(active.status).toBe("running");
  await page
    .getByRole("button", { name: "Сжать в Compresso", exact: true })
    .click();
  await expect(
    page.getByRole("status").filter({ hasText: "Передано в Compresso" }),
  ).toBeVisible({ timeout: 25000 });
  await expect(
    cp.getByText(
      "Получен файл из FluxGrab. Добавим в очередь после текущей обработки.",
      { exact: true },
    ),
  ).toBeVisible();
  expect((await cp.evaluate(() => window.compresso.snapshot())).id).toBe(
    active.id,
  );
  await cp.evaluate(() => window.compresso.cancel());
  await expect
    .poll(() =>
      cp.evaluate(async () => (await window.compresso.snapshot()).status),
    )
    .toBe("cancelled");
  await expect(
    cp.getByText(path.basename(downloadJob.output), { exact: true }),
  ).toBeVisible();
  expect((await cp.evaluate(() => window.compresso.snapshot())).status).toBe(
    "cancelled",
  );
  expect(fs.existsSync(long)).toBe(true);
});

test("audio-only results retain individual file actions without offering Compresso", async () => {
  await openCo();
  const job = await download(104);
  expect(job.outputs).toHaveLength(2);
  const error = await page.evaluate(
    (id) =>
      window.fluxgrab.compress(id).then(
        () => "",
        (e) => e.message,
      ),
    job.id,
  );
  expect(error).toContain("нет видеодорожки");
  await page.locator(".record-files summary").click();
  await expect(page.locator(".record-files button")).toHaveCount(2);
  await expect(
    page.getByRole("button", { name: "Сжать в Compresso", exact: true }),
  ).toHaveCount(0);
});
