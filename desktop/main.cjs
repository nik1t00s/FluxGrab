const {
  app,
  BrowserWindow,
  ipcMain,
  dialog,
  shell,
  clipboard,
} = require("electron");
const fs = require("node:fs"),
  path = require("node:path");
const { pathToFileURL } = require("node:url");
const { BackendBridge } = require("./backend-bridge.cjs");
const profile = process.argv.find((arg) => arg.startsWith("--profile-dir="));
if (profile) app.setPath("userData", path.resolve(profile.slice(14)));
const root = path.resolve(__dirname, ".."),
  renderer = path.join(root, "renderer/index.html");
let window,
  bridge,
  closing = false,
  prompt = false;
function backend() {
  if (!bridge)
    bridge = new BackendBridge({
      packaged: app.isPackaged,
      root,
      resources: process.resourcesPath,
      profile: app.getPath("userData"),
      output: app.getPath("downloads"),
      legacy: profile
        ? null
        : path.join(app.getPath("home"), ".fluxgrab/history.json"),
      onJob: (snapshot) => {
        if (!window.isDestroyed())
          window.webContents.send("state:changed", snapshot);
      },
      onError: (error) => {
        if (!window.isDestroyed())
          window.webContents.send("backend:error", error);
      },
    });
  return bridge;
}
function register(channel, handler) {
  ipcMain.handle(channel, (event, ...args) => {
    if (
      event.sender !== window.webContents ||
      event.senderFrame?.url !== pathToFileURL(renderer).href
    )
      throw new Error("Недопустимый источник команды.");
    return handler(...args);
  });
}
function createWindow() {
  window = new BrowserWindow({
    width: 1240,
    height: 850,
    minWidth: 860,
    minHeight: 640,
    title: "FluxGrab",
    backgroundColor: "#f7f8fa",
    icon: path.join(root, "assets/icon.ico"),
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  window.setMenuBarVisibility(false);
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  register("app:bootstrap", () => backend().request("bootstrap"));
  register("preferences:save", (patch) =>
    backend().request("configure", patch),
  );
  register("clipboard:read", () => clipboard.readText());
  register("output:pick", async () => {
    const selected = await dialog.showOpenDialog(window, {
      properties: ["openDirectory", "createDirectory"],
    });
    if (selected.canceled) return null;
    await backend().request("configure", { output: selected.filePaths[0] });
    return selected.filePaths[0];
  });
  for (const [channel, method] of [
    ["info:fetch", "fetch"],
    ["info:cancel", "cancel_fetch"],
    ["queue:add", "add"],
    ["queue:start", "start"],
    ["queue:cancel", "cancel"],
    ["queue:remove", "remove"],
    ["queue:retry", "retry"],
    ["queue:clear", "clear_finished"],
    ["state:snapshot", "snapshot"],
  ])
    register(channel, (params = {}) => backend().request(method, params));
  register("result:compress", async (id, index = 0) => {
    const job = bridge?.snapshot?.jobs.find(
      (job) => job.id === id && job.status === "success",
    );
    const file = job?.outputs?.[index] ?? (index === 0 ? job?.output : null);
    const { supported, sendToCompresso } = require("./compresso.cjs");
    if (!Number.isInteger(index) || index < 0 || !file || !fs.existsSync(file))
      throw Error("Готовый файл не найден.");
    if (!supported.test(file))
      throw Error(
        "Compresso работает с видео и фотографиями; аудиофайл передать нельзя.",
      );
    let executable = app.isPackaged
      ? path.resolve(
          path.dirname(app.getPath("exe")),
          "../../../Compresso/dist/win-unpacked/Compresso.exe",
        )
      : path.resolve(root, "../Compresso/dist/win-unpacked/Compresso.exe");
    if (!fs.existsSync(executable)) {
      const selected = await dialog.showOpenDialog(window, {
        title: "Найдите Compresso.exe",
        properties: ["openFile"],
        filters: [{ name: "Compresso", extensions: ["exe"] }],
      });
      if (selected.canceled) return false;
      executable = selected.filePaths[0];
      if (path.basename(executable).toLowerCase() !== "compresso.exe")
        throw Error("Выберите Compresso.exe.");
    }
    return sendToCompresso({ executable, file });
  });
  register("result:transcribe", async (id, index = 0) => {
    const job = bridge?.snapshot?.jobs.find(
      (job) => job.id === id && job.status === "success",
    );
    const file = job?.outputs?.[index] ?? (index === 0 ? job?.output : null);
    const { supported, sendToVidBrief } = require("./vidbrief.cjs");
    if (!Number.isInteger(index) || index < 0 || !file || !fs.existsSync(file))
      throw Error("Готовый файл не найден.");
    if (!supported.test(file))
      throw Error(
        "VidBrief принимает видео и аудио.",
      );
    let executable = app.isPackaged
      ? path.resolve(
          path.dirname(app.getPath("exe")),
          "../../../../VidBrief/dist/win-unpacked/VidBrief.exe",
        )
      : path.resolve(root, "../../VidBrief/dist/win-unpacked/VidBrief.exe");
    if (!fs.existsSync(executable)) {
      const selected = await dialog.showOpenDialog(window, {
        title: "Найдите VidBrief.exe",
        properties: ["openFile"],
        filters: [{ name: "VidBrief", extensions: ["exe"] }],
      });
      if (selected.canceled) return false;
      executable = selected.filePaths[0];
      if (path.basename(executable).toLowerCase() !== "vidbrief.exe")
        throw Error("Выберите VidBrief.exe.");
    }
    return sendToVidBrief({ executable, file });
  });
  register("result:show", (id, index = 0) => {
    const job = bridge?.snapshot?.jobs.find(
      (job) => job.id === id && job.status === "success",
    );
    const file = job?.outputs?.[index] ?? (index === 0 ? job?.output : null);
    if (!Number.isInteger(index) || index < 0 || !file || !fs.existsSync(file))
      throw new Error("Готовый файл не найден.");
    shell.showItemInFolder(file);
    return true;
  });
  register("output:open", async () => {
    const data = await backend().request("bootstrap");
    if (!fs.existsSync(data.preferences.output))
      throw new Error(
        "Папка ещё не создана. Выберите существующую папку или скачайте первый файл.",
      );
    const error = await shell.openPath(data.preferences.output);
    if (error) throw new Error(error);
    return true;
  });
  window.on("close", async (event) => {
    if (closing) return;
    event.preventDefault();
    if (prompt) return;
    prompt = true;
    const state = bridge?.snapshot;
    const active =
      state?.fetch.status === "loading" ||
      ["running", "stopping"].includes(state?.queue_status);
    if (active) {
      const choice = await dialog.showMessageBox(window, {
        type: "question",
        buttons: ["Продолжить работу", "Остановить и закрыть"],
        defaultId: 0,
        cancelId: 0,
        message: "Задача ещё выполняется.",
        detail:
          "Готовые файлы останутся. Незавершённая загрузка и её временные файлы будут удалены.",
      });
      if (choice.response === 0) {
        prompt = false;
        return;
      }
    }
    if (bridge && !(await bridge.dispose())) {
      prompt = false;
      await dialog.showMessageBox(window, {
        type: "error",
        message: "Не удалось завершить загрузчик. Окно осталось открытым.",
      });
      return;
    }
    closing = true;
    window.close();
  });
  window
    .loadFile(renderer)
    .catch((error) =>
      dialog.showErrorBox("FluxGrab", "Интерфейс не собран: " + error.message),
    );
}
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance", () => {
    if (window) {
      window.show();
      window.focus();
    }
  });
  app.whenReady().then(createWindow);
  app.on("before-quit", (event) => {
    if (bridge && !bridge.closed && !closing) {
      event.preventDefault();
      window.close();
    }
  });
  app.on("window-all-closed", () => app.quit());
}
