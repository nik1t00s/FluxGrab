const { test, expect, _electron: electron } = require("@playwright/test");
const fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path"),
  readline = require("node:readline");
const { spawn, execFileSync } = require("node:child_process");
const root = path.resolve(__dirname, "../..");
let app, page, temp, server, base, output, errors;
test.beforeEach(async () => {
  temp = fs.mkdtempSync(path.join(os.tmpdir(), "fluxgrab-e2e-"));
  output = path.join(temp, "output");
  fs.mkdirSync(output);
  server = spawn(
    path.join(root, ".build-env/Scripts/python.exe"),
    ["-u", path.join(root, "tests/media_fixture.py"), path.join(temp, "media")],
    { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] },
  );
  const ready = await new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("Media fixture failed to start")),
      15000,
    );
    server.stderr.on("data", (data) => reject(new Error(data.toString())));
    readline.createInterface({ input: server.stdout }).on("line", (line) => {
      const value = JSON.parse(line);
      if (value.port) {
        clearTimeout(timer);
        resolve(value);
      }
    });
  });
  base = `http://127.0.0.1:${ready.port}`;
  const profile = path.join(temp, "profile");
  fs.mkdirSync(profile);
  fs.writeFileSync(
    path.join(profile, "preferences.json"),
    JSON.stringify({ output, theme: "light" }),
  );
  app = await electron.launch({
    executablePath: process.env.FLUXGRAB_EXECUTABLE || require("electron"),
    args: [
      ...(process.env.FLUXGRAB_EXECUTABLE ? [] : [root]),
      `--profile-dir=${profile}`,
    ],
    env: { ...process.env, NO_PROXY: "127.0.0.1,localhost" },
  });
  page = await app.firstWindow();
  errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await expect(
    page.getByRole("heading", { name: "Сохраните то, что нравится" }),
  ).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(async () => !!(await window.fluxgrab.bootstrap()).health),
    )
    .toBe(true);
});
test.afterEach(async () => {
  if (app) await app.close();
  expect(errors).toEqual([]);
  if (server) {
    const stopped = new Promise((resolve) => server.once("exit", resolve));
    server.stdin.end();
    await stopped;
  }
  const target = path.resolve(temp);
  if (
    !target.startsWith(path.resolve(os.tmpdir()) + path.sep) ||
    !path.basename(target).startsWith("fluxgrab-e2e-")
  )
    throw new Error("Unsafe cleanup");
  fs.rmSync(target, { recursive: true, force: true });
});
const snapshot = () => page.evaluate(() => window.fluxgrab.snapshot());
async function fetch(path = "/video.html") {
  await page.getByLabel("Ссылка на видео", { exact: true }).fill(base + path);
  await page
    .getByRole("button", { name: "Получить информацию", exact: true })
    .click();
  await expect
    .poll(async () => (await snapshot()).fetch.status, { timeout: 30000 })
    .toBe("ready");
}
async function add() {
  await page.getByRole("button", { name: "В очередь", exact: true }).click();
  await expect(
    page.getByText("Добавлено в очередь", { exact: true }),
  ).toBeVisible();
}
async function start() {
  await page.getByRole("button", { name: "Скачать всё", exact: true }).click();
  await expect
    .poll(async () => (await snapshot()).queue_status, { timeout: 30000 })
    .toBe("completed");
  return snapshot();
}

test("metadata preview, explicit queue start and actual video plus MP3", async () => {
  await fetch();
  await expect(
    page.getByRole("img", { name: /Превью Studio motion/ }),
  ).toBeVisible();
  expect(fs.readdirSync(output)).toEqual([]);
  await add();
  await page.getByRole("button", { name: /Только аудио/ }).click();
  await add();
  await page
    .getByRole("navigation")
    .getByRole("button", { name: /Очередь/ })
    .click();
  const state = await start();
  expect(state.jobs.map((job) => job.status)).toEqual(["success", "success"]);
  expect(state.jobs[0].output.endsWith(".mp4")).toBe(true);
  expect(state.jobs[1].output.endsWith(".mp3")).toBe(true);
  await app.evaluate(({ shell }) => {
    shell.showItemInFolder = () => {};
    shell.openPath = async () => "";
  });
  await page
    .getByLabel(/Показать файл/)
    .first()
    .click();
  await page
    .getByRole("button", { name: "Папка загрузок", exact: true })
    .click();
});
test("selected DASH video is really merged with audio", async () => {
  await fetch("/dash.mpd");
  const info = (await snapshot()).info;
  const format = info.formats.find((item) => item.has_video && !item.has_audio);
  expect(format).toBeTruthy();
  await page.getByLabel("Доступный формат").selectOption(format.format_id);
  await add();
  const state = await start();
  expect(state.jobs[0].status).toBe("success");
  const report = JSON.parse(
    execFileSync(
      "ffprobe",
      ["-v", "error", "-show_streams", "-of", "json", state.jobs[0].output],
      { encoding: "utf8", windowsHide: true },
    ),
  );
  expect(report.streams.map((item) => item.codec_type).sort()).toEqual([
    "audio",
    "video",
  ]);
});
test("duplicate filenames never overwrite existing downloads", async () => {
  await fetch();
  await add();
  await add();
  const state = await start();
  expect(state.jobs.every((job) => job.status === "success")).toBe(true);
  expect(state.jobs[0].output).not.toBe(state.jobs[1].output);
  expect(fs.readFileSync(state.jobs[0].output)).toEqual(
    fs.readFileSync(state.jobs[1].output),
  );
  expect(
    fs.readdirSync(output).some((name) => name.startsWith(".fluxgrab-")),
  ).toBe(false);
});
test("cancel metadata and download, retry and retain completed files", async () => {
  await page
    .getByLabel("Ссылка на видео", { exact: true })
    .fill(base + "/wait.html");
  await page
    .getByRole("button", { name: "Получить информацию", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Отменить поиск", exact: true })
    .click();
  await expect
    .poll(async () => (await snapshot()).fetch.status)
    .toBe("cancelled");
  await fetch();
  await add();
  await start();
  const first = (await snapshot()).jobs[0].output;
  await fetch("/slow.html");
  await add();
  await page.getByRole("button", { name: "Скачать всё", exact: true }).click();
  await page
    .getByRole("button", { name: "Остановить очередь", exact: true })
    .click();
  await expect
    .poll(async () => (await snapshot()).queue_status, { timeout: 15000 })
    .toBe("stopped");
  expect(fs.existsSync(first)).toBe(true);
  expect(
    fs.readdirSync(output).some((name) => name.startsWith(".fluxgrab-")),
  ).toBe(false);
  const job = (await snapshot()).jobs[1];
  expect(job.status).toBe("cancelled");
  await page.getByLabel(`Повторить ${job.title}`).click();
  await expect
    .poll(async () => (await snapshot()).queue_status, { timeout: 30000 })
    .toBe("completed");
  expect((await snapshot()).jobs[1].status).toBe("success");
});
test("bad source keeps remaining queue working and error can be retried", async () => {
  await fetch();
  await add();
  await fetch("/dash.mpd");
  await add();
  fs.renameSync(
    path.join(temp, "media", "clip.mp4"),
    path.join(temp, "media", "offline.mp4"),
  );
  const state = await start();
  expect(state.jobs.map((job) => job.status)).toEqual(["error", "success"]);
  fs.renameSync(
    path.join(temp, "media", "offline.mp4"),
    path.join(temp, "media", "clip.mp4"),
  );
  await page.getByLabel(`Повторить ${state.jobs[0].title}`).click();
  await expect
    .poll(async () => (await snapshot()).queue_status, { timeout: 30000 })
    .toBe("completed");
  expect((await snapshot()).jobs[0].status).toBe("success");
});
test("clipboard, native output picker and local history across restart", async () => {
  await app.evaluate(
    ({ clipboard, dialog }, params) => {
      clipboard.readText = () => params.url;
      dialog.showOpenDialog = async () => ({
        canceled: false,
        filePaths: [params.output],
      });
    },
    { url: base + "/video.html", output },
  );
  await page.getByLabel("Вставить ссылку из буфера").click();
  await expect(page.getByLabel("Ссылка на видео", { exact: true })).toHaveValue(
    base + "/video.html",
  );
  await page
    .getByRole("button", { name: "Изменить папку", exact: true })
    .click();
  await fetch();
  await page
    .getByRole("navigation")
    .getByRole("button", { name: "Недавние ссылки", exact: true })
    .click();
  await expect(page.getByLabel("Открыть ссылку 1")).toBeVisible();
  await app.close();
  app = null;
  const profile = path.join(temp, "profile");
  app = await electron.launch({
    executablePath: process.env.FLUXGRAB_EXECUTABLE || require("electron"),
    args: [
      ...(process.env.FLUXGRAB_EXECUTABLE ? [] : [root]),
      `--profile-dir=${profile}`,
    ],
    env: { ...process.env, NO_PROXY: "127.0.0.1,localhost" },
  });
  page = await app.firstWindow();
  await page
    .getByRole("navigation")
    .getByRole("button", { name: "Недавние ссылки", exact: true })
    .click();
  await expect(page.getByLabel("Открыть ссылку 1")).toBeVisible();
  await page.getByLabel("Открыть ссылку 1").click();
  await expect
    .poll(async () => (await snapshot()).fetch.status, { timeout: 30000 })
    .toBe("ready");
});
test("themes, responsive window, zoom and visible keyboard focus", async () => {
  await fetch();
  for (const [width, height, zoom] of [
    [1240, 850, 1],
    [1024, 720, 1],
    [860, 640, 1],
    [1240, 850, 1.5],
  ]) {
    await app.evaluate(
      ({ BrowserWindow }, size) => {
        const window = BrowserWindow.getAllWindows()[0];
        window.setSize(size[0], size[1]);
        window.webContents.setZoomFactor(size[2]);
      },
      [width, height, zoom],
    );
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await expect(
      page.getByRole("button", { name: "В очередь", exact: true }),
    ).toBeVisible();
    const overlap = await page.evaluate(() => {
      const a = document.querySelector("main").getBoundingClientRect(),
        b = document.querySelector(".options").getBoundingClientRect();
      return (
        Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) *
        Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top))
      );
    });
    expect(overlap).toBe(0);
  }
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    window.setSize(1240, 850);
    window.webContents.setZoomFactor(1);
  });
  await page.keyboard.press("Tab");
  expect(
    await page.evaluate(
      () => getComputedStyle(document.activeElement).outlineStyle,
    ),
  ).toBe("solid");
  await page.evaluate(() => {
    document.activeElement?.blur();
    document.querySelector("main").scrollTop = 0;
  });
  const docs = path.join(root, "docs/screenshots");
  fs.mkdirSync(docs, { recursive: true });
  const style =
    ".destination p{font-size:0}.destination p:after{content:'Локальная папка загрузок';font-size:10px}";
  await page.screenshot({
    path: path.join(docs, "download-light.png"),
    animations: "disabled",
    style,
  });
  await page.getByLabel("Включить тёмную тему").click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.screenshot({
    path: path.join(docs, "download-dark.png"),
    animations: "disabled",
    style,
  });
});
test("closing active work can continue or cancel all owned processes", async () => {
  const bootstrap = await page.evaluate(() => window.fluxgrab.bootstrap());
  expect(bootstrap.health.bundled).toBe(!!process.env.FLUXGRAB_EXECUTABLE);
  expect(bootstrap.health.ejs).toBe(true);
  expect(await page.evaluate(() => typeof window.require)).toBe("undefined");
  await fetch("/slow.html");
  await add();
  await page.getByRole("button", { name: "Скачать всё", exact: true }).click();
  const pid = await app.evaluate(
    () =>
      process
        ._getActiveHandles()
        .find((handle) =>
          handle.spawnargs?.some((arg) =>
            /worker\.py|fluxgrab-backend\.exe/.test(arg),
          ),
        )?.pid,
  );
  expect(pid).toBeGreaterThan(0);
  await app.evaluate(({ dialog, BrowserWindow }) => {
    dialog.showMessageBox = async () => ({ response: 0 });
    BrowserWindow.getAllWindows()[0].close();
  });
  await expect(
    page.getByRole("button", { name: "Остановить очередь", exact: true }),
  ).toBeVisible();
  const closed = app.waitForEvent("close");
  await app.evaluate(({ dialog, BrowserWindow }) => {
    dialog.showMessageBox = async () => ({ response: 1 });
    BrowserWindow.getAllWindows()[0].close();
  });
  await closed;
  app = null;
  await expect
    .poll(() => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    })
    .toBe(false);
  expect(fs.readdirSync(output)).toEqual([]);
});
