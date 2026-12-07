const fs = require("node:fs");
const path = require("node:path");
const net = require("node:net");
const { randomUUID } = require("node:crypto");
const supported =
  /\.(mp4|mkv|mov|avi|wmv|flv|webm|m4v|ts|mpeg|mpg|jpg|jpeg|png|webp|bmp|tif|tiff|heic|heif)$/i;
async function sendToCompresso({ executable, file, timeout = 20000 }) {
  if (
    !path.isAbsolute(file) ||
    !supported.test(file) ||
    !fs.statSync(file).isFile()
  )
    throw Error("Compresso принимает существующие видео и фотографии.");
  if (!fs.existsSync(executable)) throw Error("Compresso.exe не найден.");
  const pipe = "\\\\.\\pipe\\fluxgrab-compresso-" + randomUUID();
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
      socket.on("error", () => {});
      socket.on("close", () => sockets.delete(socket));
      socket.on("data", (chunk) => {
        buffer += chunk.toString();
        if (buffer.length > 8192) return socket.destroy();
        if (!buffer.includes("\n")) return;
        try {
          const data = JSON.parse(buffer.split("\n")[0]);
          if (data.file !== file) return socket.destroy();
          finish(
            data.ok ? null : Error(data.error || "Compresso не принял файл."),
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
            "Compresso не подтвердил приём. Проверьте его окно и версию приложения.",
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
          finish(Error("Не удалось открыть Compresso: " + e.message)),
        );
        child.unref();
      } catch (e) {
        finish(e);
      }
    });
  });
}
module.exports = { supported, sendToCompresso };
