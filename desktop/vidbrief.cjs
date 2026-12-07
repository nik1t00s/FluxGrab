const fs = require("node:fs");
const path = require("node:path");
const net = require("node:net");
const { randomUUID } = require("node:crypto");
const supported =
  /\.(mp4|mkv|mov|avi|webm|m4v|ts|mpeg|mpg|flv|wmv|mp3|wav|m4a|flac|aac|ogg|opus|m4b)$/i;
async function sendToVidBrief({ executable, file, timeout = 20000 }) {
  if (
    !path.isAbsolute(file) ||
    !supported.test(file) ||
    !fs.statSync(file).isFile()
  )
    throw Error("VidBrief принимает существующие видео и аудио.");
  if (!fs.existsSync(executable)) throw Error("VidBrief.exe не найден.");
  const pipe = "\\\\.\\pipe\\fluxgrab-vidbrief-" + randomUUID();
  return new Promise((resolve, reject) => {
    const sockets = new Set();
    let child,
      settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      for (const socket of sockets) socket.destroy();
      server.close();
      error ? reject(error) : resolve(value);
    };
    const server = net.createServer((socket) => {
      sockets.add(socket);
      let buffer = "";
      socket.setEncoding("utf8");
      socket.on("error", () => {});
      socket.on("close", () => sockets.delete(socket));
      socket.on("data", (chunk) => {
        buffer += chunk;
        if (buffer.length > 8192) return socket.destroy();
        if (!buffer.includes("\n")) return;
        try {
          const data = JSON.parse(buffer.split("\n")[0]);
          if (data.file !== file) return socket.destroy();
          finish(
            data.ok ? null : Error(data.error || "VidBrief не принял файл."),
            true,
          );
        } catch {
          socket.destroy();
        }
      });
    });
    const timer = setTimeout(
      () =>
        finish(
          Error(
            "VidBrief не подтвердил приём. Проверьте его окно и версию приложения.",
          ),
        ),
      timeout,
    );
    server.on("error", (e) => finish(e));
    server.listen(pipe, () => {
      const env = { ...process.env };
      delete env.ELECTRON_RUN_AS_NODE;
      try {
        child = require("node:child_process").spawn(
          executable,
          [`--import-file=${file}`, `--import-reply=${pipe}`],
          { env, windowsHide: true, detached: true, stdio: "ignore" },
        );
        child.once("error", (e) =>
          finish(Error("Не удалось открыть VidBrief: " + e.message)),
        );
        child.unref();
      } catch (e) {
        finish(e);
      }
    });
  });
}
module.exports = { supported, sendToVidBrief };
