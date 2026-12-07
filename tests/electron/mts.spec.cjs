const { test, expect, _electron: electron } = require("@playwright/test");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const readline = require("node:readline");
const { spawn } = require("node:child_process");
const root = path.resolve(__dirname, "../..");
let app, page, temp, server, base, output;
test.setTimeout(60000);
test.beforeEach(async () => {
  temp = fs.mkdtempSync(path.join(os.tmpdir(), "fluxgrab-mts-e2e-"));
  output = path.join(temp, "output");
  fs.mkdirSync(output);
  const profile = path.join(temp, "profile");
  fs.mkdirSync(profile);
  fs.writeFileSync(
    path.join(profile, "preferences.json"),
    JSON.stringify({ output, theme: "light" }),
  );
  server = spawn(
    path.join(root, ".build-env/Scripts/python.exe"),
    ["-u", path.join(root, "tests/mts_fixture.py"), path.join(temp, "media")],
    { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] },
  );
  const ready = await new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(Error("Fixture start timeout")),
      15000,
    );
    server.stderr.on("data", (d) => reject(Error(d.toString())));
    readline.createInterface({ input: server.stdout }).on("line", (line) => {
      const data = JSON.parse(line);
      clearTimeout(timer);
      resolve(data);
    });
  });
  base = `http://127.0.0.1:${ready.port}`;
  const env = {
    ...process.env,
    NO_PROXY: "127.0.0.1,localhost",
    MTS_LINK_TEST_API: base,
  };
  delete env.ELECTRON_RUN_AS_NODE;
  app = await electron.launch({
    executablePath: process.env.FLUXGRAB_EXECUTABLE || require("electron"),
    args: [
      ...(process.env.FLUXGRAB_EXECUTABLE ? [] : [root]),
      `--profile-dir=${profile}`,
    ],
    env,
  });
  page = await app.firstWindow();
  await expect(
    page.getByRole("heading", {
      name: "Сохраните то, что нравится",
      exact: true,
    }),
  ).toBeVisible();
  await page.evaluate(() => window.fluxgrab.bootstrap());
});
test.afterEach(async () => {
  if (app) await app.close();
  if (server) {
    const stopped = new Promise((resolve) => server.once("exit", resolve));
    server.stdin.end();
    await stopped;
  }
  const target = path.resolve(temp);
  if (
    !target.startsWith(path.resolve(os.tmpdir()) + path.sep) ||
    !path.basename(target).startsWith("fluxgrab-mts-e2e-")
  )
    throw Error("Unsafe cleanup");
  fs.rmSync(target, { recursive: true, force: true });
});
const snapshot = () => page.evaluate(() => window.fluxgrab.snapshot());
async function fetch(record = 101) {
  await page
    .getByRole("textbox", { name: "Ссылка на видео", exact: true })
    .fill(
      `https://events.webinar.ru/record-new/${record}/fixture-private-token`,
    );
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
  await page
    .getByRole("navigation")
    .getByRole("button", { name: /Очередь/ })
    .click();
  await page.getByRole("button", { name: "Скачать всё", exact: true }).click();
  await expect
    .poll(async () => (await snapshot()).queue_status, { timeout: 35000 })
    .toBe("completed");
}
test("MTS auto-detection, exact track metadata and explicit queue", async () => {
  await fetch();
  await expect(page.locator(".mts-options")).toContainText("Видеодорожек: 2");
  await expect(page.locator(".mts-options")).toContainText("Аудиодорожек: 2");
  await expect(page.getByRole("group", { name: "Режим загрузки" })).toHaveCount(
    0,
  );
  expect(fs.readdirSync(output)).toEqual([]);
  expect(JSON.stringify(await snapshot())).not.toContain(
    "fixture-private-token",
  );
  await add();
  await start();
  const job = (await snapshot()).jobs[0];
  expect(job.status).toBe("success");
  expect(job.outputs).toHaveLength(1);
  expect(fs.existsSync(job.output)).toBe(true);
});
test("audio-only record exposes and reveals both result files", async () => {
  await fetch(104);
  await add();
  await start();
  expect((await snapshot()).jobs[0].outputs).toHaveLength(2);
  await page.locator(".record-files summary").click();
  await expect(page.locator(".record-files button")).toHaveCount(2);
  await app.evaluate(({ shell }) => {
    shell.showItemInFolder = () => {};
  });
  await page.locator(".record-files button").nth(1).click();
  const id = (await snapshot()).jobs[0].id;
  expect(
    await page.evaluate(
      (id) =>
        window.fluxgrab.reveal(id, 50).then(
          () => "",
          (e) => e.message,
        ),
      id,
    ),
  ).toContain("Готовый файл не найден");
});
test("MTS access errors hide secret and an edited input cannot queue stale metadata", async () => {
  await fetch();
  await page
    .getByRole("textbox", { name: "Ссылка на видео", exact: true })
    .fill("https://example.com/new");
  await expect(
    page.getByRole("button", { name: "В очередь", exact: true }),
  ).toBeDisabled();
  await page
    .getByRole("textbox", { name: "Ссылка на видео", exact: true })
    .fill("https://events.webinar.ru/record-new/403/fixture-private-token");
  await page
    .getByRole("button", { name: "Получить информацию", exact: true })
    .click();
  await expect.poll(async () => (await snapshot()).fetch.status).toBe("error");
  await expect(page.getByRole("alert")).not.toContainText(
    "fixture-private-token",
  );
  expect((await snapshot()).history).toHaveLength(0);
});
test("MTS card in both themes and small desktop layouts", async () => {
  await fetch();
  await page
    .getByRole("textbox", { name: "Ссылка на видео", exact: true })
    .fill("");
  const folder = path.join(root, "test-results/mts-previews");
  fs.mkdirSync(folder, { recursive: true });
  for (const width of [1280, 1024, 860]) {
    await app.evaluate(
      ({ BrowserWindow }, width) =>
        BrowserWindow.getAllWindows()[0].setContentSize(width, 850),
      width,
    );
    for (const theme of ["light", "dark"]) {
      await page.evaluate(
        (theme) => window.fluxgrab.preferences({ theme }),
        theme,
      );
      await page.evaluate(
        (theme) => (document.documentElement.dataset.theme = theme),
        theme,
      );
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      await page.screenshot({
        path: path.join(folder, `${width}-${theme}.png`),
        animations: "disabled",
      });
    }
  }
});
