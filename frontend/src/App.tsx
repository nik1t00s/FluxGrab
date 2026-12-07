import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowDownToLine,
  ArrowRight,
  Check,
  ChevronRight,
  Clipboard,
  Clock,
  Download,
  FileAudio,
  FileVideo,
  FolderOpen,
  History,
  Layers3,
  Link2,
  Loader2,
  MonitorPlay,
  Moon,
  Music2,
  Plus,
  RotateCcw,
  Settings2,
  ShieldCheck,
  Square,
  Sun,
  Trash2,
  X,
} from "lucide-react";
import type { Api, Bootstrap, Job, Snapshot } from "./types";
function size(value: number) {
  if (!value) return "—";
  const units = ["Б", "КБ", "МБ", "ГБ"];
  let index = 0;
  while (value >= 1024 && index < 3) {
    value /= 1024;
    index++;
  }
  return `${value.toLocaleString("ru-RU", { maximumFractionDigits: 1 })} ${units[index]}`;
}
const navigation = [
  { id: "download", label: "Новая загрузка", icon: Download },
  { id: "queue", label: "Очередь", icon: Layers3 },
  { id: "history", label: "Недавние ссылки", icon: History },
  { id: "tools", label: "Приложение", icon: Settings2 },
];
export function App() {
  const api = window.fluxgrab;
  const [data, setData] = useState<Bootstrap | null>(null),
    [state, setState] = useState<Snapshot | null>(null),
    [loading, setLoading] = useState(true),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const [view, setView] = useState("download"),
    [url, setUrl] = useState(""),
    [mode, setMode] = useState<"video" | "audio">("video"),
    [formatId, setFormatId] = useState(""),
    [filter, setFilter] = useState("all"),
    [added, setAdded] = useState(false);
  const [handoff, setHandoff] = useState({ id: "", message: "" });
  const lock = useRef(false);
  const requestedUrl = useRef("");
  const accept = useCallback(
    (next: Snapshot) =>
      setState((old) => (old && old.revision > next.revision ? old : next)),
    [],
  );
  const apply = useCallback(
    (next: Bootstrap) => {
      setData(next);
      accept(next.snapshot);
      document.documentElement.dataset.theme = next.preferences.theme;
    },
    [accept],
  );
  const boot = useCallback(async () => {
    if (!api) {
      setError("Откройте FluxGrab.exe для получения информации и скачивания.");
      setLoading(false);
      return;
    }
    try {
      apply(await api.bootstrap());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [api, apply]);
  useEffect(() => {
    void boot();
    if (!api) return;
    const off = api.onState(accept),
      offError = api.onError((message) => {
        setError(message);
        setState((old) =>
          old
            ? {
                ...old,
                queue_status: "stopped",
                fetch: { ...old.fetch, status: "error", error: message },
                jobs: old.jobs.map((job) =>
                  job.status === "running"
                    ? { ...job, status: "error", error: message }
                    : job,
                ),
              }
            : old,
        );
      });
    return () => {
      off();
      offError();
    };
  }, [api, boot, accept]);
  useEffect(() => {
    setFormatId("");
    setAdded(false);
  }, [state?.info?.id, mode]);
  async function action(task: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      await task();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  const info = state?.info;
  const isMts = info?.provider === "mts";
  const fetching = state?.fetch.status === "loading";
  const active =
    state?.queue_status === "running" || state?.queue_status === "stopping";
  const jobs = state?.jobs || [];
  const queued = jobs.filter((job) => job.status === "queued");
  const completed = jobs.filter((job) => job.status === "success");
  const failed = jobs.filter((job) => job.status === "error");
  const visibleJobs = jobs.filter(
    (job) =>
      filter === "all" ||
      (filter === "ready" && job.status === "success") ||
      (filter === "waiting" && ["queued", "running"].includes(job.status)) ||
      (filter === "error" && ["error", "cancelled"].includes(job.status)),
  );
  const formats =
    info?.formats.filter((item) =>
      mode === "video"
        ? item.has_video && (data?.health.ffmpeg || item.has_audio)
        : item.has_audio,
    ) || [];
  const selected = formats.find((item) => item.format_id === formatId);
  const needsFfmpeg =
    mode === "audio" ||
    (!!selected && selected.has_video && !selected.has_audio);
  const canAdd =
    !!info &&
    !fetching &&
    url.trim() === (isMts ? requestedUrl.current : info.webpage_url) &&
    (isMts
      ? !!data?.health.ffmpeg && !!data?.health.ffprobe
      : !needsFfmpeg || data?.health.ffmpeg);
  function fetch(value = url) {
    void action(async () => {
      setAdded(false);
      setFormatId("");
      accept(await api!.fetch(value.trim()));
      requestedUrl.current = value.trim();
      setUrl(value.trim());
      setView("download");
    });
  }
  function theme() {
    void action(async () =>
      apply(
        await api!.preferences({
          theme: data?.preferences.theme === "dark" ? "light" : "dark",
        }),
      ),
    );
  }
  function add() {
    void action(async () => {
      accept(
        await api!.add({
          info_id: info!.id,
          mode: isMts ? "record" : mode,
          format_id: isMts ? null : formatId || null,
        }),
      );
      setAdded(true);
    });
  }
  function retry(job: Job) {
    void action(async () => {
      accept(await api!.retry(job.id));
      if (!active) accept(await api!.start());
    });
  }
  const compressible = (file: string) =>
    /\.(mp4|mkv|mov|avi|wmv|flv|webm|m4v|ts|mpeg|mpg|jpg|jpeg|png|webp|bmp|tif|tiff|heic|heif)$/i.test(
      file,
    );
  function compress(job: Job, index = 0) {
    void action(async () => {
      setHandoff({ id: job.id, message: "" });
      if (await api!.compress(job.id, index))
        setHandoff({
          id: job.id,
          message: "Передано в Compresso. Сжатие запускается там вручную.",
        });
    });
  }
  function transcribeButton(job: Job, file: string, index = 0) {
    if (!/\.(mp4|mkv|mov|avi|webm|m4v|ts|mpeg|mpg|flv|wmv|mp3|wav|m4a|flac|aac|ogg|opus|m4b)$/i.test(file)) return null;
    return <button className="compress-result" disabled={busy} onClick={() =>
      void action(async () => {
        setHandoff({ id: job.id, message: "" });
        if (await api!.transcribe(job.id, index))
          setHandoff({ id: job.id, message: "Файл в очереди VidBrief. Запустите расшифровку вручную." });
      })
    }>Расшифровать в VidBrief <ArrowRight size={13}/></button>;
  }
  function renderJob(job: Job) {
    const hasVideo =
      job.mode !== "audio" &&
      !(
        job.mode === "record" &&
        job.video_tracks === 0 &&
        (job.audio_tracks ?? 0) > 0 &&
        job.audio_tracks === job.sources_count
      );
    const Icon = job.mode === "audio" ? FileAudio : FileVideo;
    return (
      <article className={`queue-item ${job.status}`} key={job.id}>
        <div className={`job-icon ${job.mode}`}>
          <Icon size={23} />
        </div>
        <div className="job-copy">
          <div>
            <h3 title={job.title}>{job.title}</h3>
            <span className={`job-status ${job.status}`}>
              {job.status === "queued"
                ? "В очереди"
                : job.status === "running"
                  ? job.phase
                  : job.status === "success"
                    ? "Готово"
                    : job.status === "error"
                      ? "Ошибка"
                      : "Остановлено"}
            </span>
          </div>
          <p>
            {job.mode === "record"
              ? "МТС Линк"
              : job.mode === "audio"
                ? "Аудио MP3"
                : "Видео"}{" "}
            · {job.format_label}
          </p>
          {job.status === "running" && (
            <>
              <progress
                aria-label={`Прогресс ${job.title}`}
                max={100}
                value={job.progress}
              />
              <small>
                {job.progress.toFixed(0)}% · {job.details || job.phase}
              </small>
            </>
          )}
          {job.status === "success" && (
            <small className="result-name" title={job.output || ""}>
              {(job.outputs?.length ?? 0) > 1
                ? `Файлов: ${job.outputs!.length} · всего ${size(job.size)}`
                : `${job.output?.split(/[\\/]/).pop()} · ${size(job.size)}`}
            </small>
          )}
          {job.status === "success" && (job.outputs?.length ?? 0) > 1 && (
            <details className="record-files">
              <summary>Файлы записи · {job.outputs!.length}</summary>
              {job.outputs!.map((file, index) => (
                <div key={file} className="record-file-actions">
                  <button
                    disabled={busy}
                    onClick={() =>
                      void action(async () => {
                        await api!.reveal(job.id, index);
                      })
                    }
                  >
                    <FolderOpen size={13} />
                    <span>{file.split(/[\\/]/).pop()}</span>
                  </button>
                  {transcribeButton(job, file, index)}
                  {hasVideo && compressible(file) && (
                    <button
                      disabled={busy}
                      onClick={() => compress(job, index)}
                      title={file.split(/[\\/]/).pop()}
                    >
                      Сжать в Compresso
                    </button>
                  )}
                </div>
              ))}
            </details>
          )}
          {job.status === "success" &&
            (job.outputs?.length ?? 0) <= 1 &&
            job.output &&
            hasVideo &&
            compressible(job.output) && (
              <button
                className="compress-result"
                disabled={busy}
                onClick={() => compress(job)}
              >
                Сжать в Compresso <ArrowRight size={13} />
              </button>
            )}
          {job.status === "success" && (job.outputs?.length ?? 0) <= 1 && job.output && transcribeButton(job, job.output)}
          {handoff.id === job.id && handoff.message && (
            <small role="status">{handoff.message}</small>
          )}
          {job.error && <p className="job-error">{job.error}</p>}
        </div>
        <div className="job-actions">
          {job.status === "success" ? (
            <button
              className="icon-button"
              aria-label={`Показать файл ${job.title}`}
              onClick={() =>
                void action(async () => {
                  await api!.reveal(job.id);
                })
              }
              disabled={busy}
            >
              <FolderOpen size={17} />
            </button>
          ) : job.status === "error" || job.status === "cancelled" ? (
            <button
              className="icon-button"
              aria-label={`Повторить ${job.title}`}
              onClick={() => retry(job)}
              disabled={busy || state?.queue_status === "stopping"}
            >
              <RotateCcw size={17} />
            </button>
          ) : null}
          <button
            className="icon-button"
            aria-label={`Убрать ${job.title}`}
            disabled={job.status === "running" || busy}
            onClick={() =>
              void action(async () => accept(await api!.remove(job.id)))
            }
          >
            <X size={16} />
          </button>
        </div>
      </article>
    );
  }
  return (
    <div className="app">
      <aside className="navigation">
        <div className="brand">
          <span>
            <ArrowDownToLine size={23} />
          </span>
          <div>
            FluxGrab<small>Видео, аудио и встречи</small>
          </div>
        </div>
        <nav aria-label="Навигация">
          {navigation.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              className={view === id ? "selected" : ""}
              onClick={() => setView(id)}
            >
              <Icon size={18} />
              <span>{label}</span>
              {id === "queue" && jobs.length > 0 && <b>{jobs.length}</b>}
            </button>
          ))}
        </nav>
        <div className="local-note">
          <ShieldCheck size={19} />
          <strong>Сохраняем на компьютер</strong>
          <p>Без загрузки ваших файлов в облако</p>
        </div>
        <button
          className="theme"
          onClick={theme}
          disabled={!data || busy}
          aria-label={
            data?.preferences.theme === "dark"
              ? "Включить светлую тему"
              : "Включить тёмную тему"
          }
        >
          {data?.preferences.theme === "dark" ? (
            <Sun size={17} />
          ) : (
            <Moon size={17} />
          )}
          <span>
            {data?.preferences.theme === "dark"
              ? "Светлая тема"
              : "Тёмная тема"}
          </span>
        </button>
      </aside>
      <div className="workspace">
        <header>
          <span>
            FluxGrab
            <ChevronRight size={13} />
            <b>{navigation.find((item) => item.id === view)?.label}</b>
          </span>
          <span className="header-note">
            <i />
            {active ? "Очередь выполняется" : "Готов к работе"}
          </span>
        </header>
        {error && (
          <div className="alert" role="alert">
            <span>{error}</span>
            <button aria-label="Закрыть сообщение" onClick={() => setError("")}>
              <X size={16} />
            </button>
          </div>
        )}
        {loading ? (
          <div className="loading">
            <Loader2 className="spin" />
            Запускаем загрузчик…
          </div>
        ) : (
          <div
            className={`content ${view === "download" ? "with-options" : ""}`}
          >
            <main>
              <div className="heading">
                <p className="eyebrow">
                  {view === "download"
                    ? "ВИДЕО И АУДИО"
                    : view === "queue"
                      ? "ОТ ССЫЛКИ К ФАЙЛУ"
                      : view === "history"
                        ? "ВЕРНУТЬСЯ К НУЖНОМУ"
                        : "НА ЭТОМ КОМПЬЮТЕРЕ"}
                </p>
                <h1>
                  {view === "download"
                    ? "Сохраните то, что нравится"
                    : view === "queue"
                      ? "Очередь загрузок"
                      : view === "history"
                        ? "Недавние ссылки"
                        : "Приложение"}
                </h1>
                <p>
                  {view === "download"
                    ? "Видео, аудио и записи МТС Линк — в одной очереди."
                    : view === "queue"
                      ? "Прогресс каждой задачи и готовые файлы."
                      : view === "history"
                        ? "Последние ссылки, по которым получена информация."
                        : "Инструменты для получения и обработки видео."}
                </p>
              </div>
              {state?.warning && (
                <div className="warning" role="alert">
                  {state.warning}
                </div>
              )}
              {view === "download" ? (
                <>
                  <section className="link-card">
                    <form
                      onSubmit={(event) => {
                        event.preventDefault();
                        fetch();
                      }}
                    >
                      <label htmlFor="video-url">Ссылка на видео</label>
                      <div>
                        <Link2 size={18} />
                        <input
                          id="video-url"
                          type="text"
                          placeholder="Ссылка на видео или запись МТС Линк"
                          value={url}
                          disabled={fetching || busy}
                          onChange={(e) => {
                            setUrl(e.target.value);
                            setAdded(false);
                          }}
                          spellCheck={false}
                        />
                        <button
                          type="button"
                          className="icon-button"
                          aria-label="Вставить ссылку из буфера"
                          disabled={fetching || busy || !api}
                          onClick={() =>
                            void action(async () => {
                              setUrl(await api!.clipboard());
                              setAdded(false);
                            })
                          }
                        >
                          <Clipboard size={17} />
                        </button>
                      </div>
                      <button
                        className="primary"
                        disabled={fetching || busy || !url.trim() || !api}
                        type="submit"
                      >
                        <Download size={16} />
                        Получить информацию
                      </button>
                    </form>
                  </section>
                  {fetching ? (
                    <div className="fetching">
                      <Loader2 size={26} className="spin" />
                      <h2>Знакомимся с видео</h2>
                      <p>Получаем название, превью и доступные форматы</p>
                      <button
                        onClick={() =>
                          void action(async () => {
                            await api!.cancelFetch();
                          })
                        }
                        disabled={busy}
                      >
                        Отменить поиск
                      </button>
                    </div>
                  ) : state?.fetch.status === "error" ? (
                    <div className="fetch-error" role="alert">
                      <h2>Не получилось открыть видео</h2>
                      <p>{state.fetch.error}</p>
                      <button
                        onClick={() => fetch()}
                        disabled={busy || !url.trim()}
                      >
                        <RotateCcw size={15} />
                        Попробовать снова
                      </button>
                    </div>
                  ) : info ? (
                    <section
                      className={`video-card ${isMts ? "record-card" : ""}`}
                    >
                      <div className="thumbnail">
                        {info.preview ? (
                          <img
                            src={info.preview}
                            alt={`Превью ${info.title}`}
                          />
                        ) : (
                          <div>
                            <MonitorPlay size={44} strokeWidth={1.25} />
                            <span>Превью недоступно</span>
                          </div>
                        )}
                        <span className="duration">
                          <Clock size={12} />
                          {info.duration_text}
                        </span>
                      </div>
                      <div className="video-copy">
                        <span className="source-badge">
                          {["Generic", "HTML5MediaEmbed"].includes(
                            info.extractor,
                          )
                            ? "Видео по ссылке"
                            : info.extractor}
                        </span>
                        <h2>{info.title}</h2>
                        <p title={info.webpage_url}>{info.webpage_url}</p>
                        <div>
                          <span>
                            <FileVideo size={13} />
                            {isMts
                              ? info.sources_count == null ||
                                info.video_tracks == null ||
                                info.audio_tracks == null
                                ? "Дорожки определим при загрузке"
                                : `${info.video_tracks ?? 0} видео · ${info.audio_tracks ?? 0} аудио`
                              : info.formats.length
                                ? `${info.formats.length} доступных форматов`
                                : "Формат подберём автоматически"}
                          </span>
                          <span>
                            <Check size={13} />
                            Информация получена
                          </span>
                        </div>
                      </div>
                    </section>
                  ) : (
                    <div className="empty-video">
                      <span>
                        <MonitorPlay size={40} strokeWidth={1.35} />
                      </span>
                      <h2>
                        {state?.fetch.status === "cancelled"
                          ? "Поиск остановлен"
                          : "Начните со ссылки"}
                      </h2>
                      <p>
                        Здесь появятся видео и доступные варианты качества.
                        <br />
                        Скачивание начнётся только после запуска очереди.
                      </p>
                    </div>
                  )}
                  {added && (
                    <div className="added" role="status">
                      <Check size={17} />
                      <span>Добавлено в очередь</span>
                      <button onClick={() => setView("queue")}>
                        Открыть очередь
                        <ArrowRight size={14} />
                      </button>
                    </div>
                  )}
                  {jobs.length > 0 && (
                    <section className="queue-preview">
                      <div className="section-heading">
                        <h2>
                          Ваша очередь <span>{jobs.length}</span>
                        </h2>
                        <button
                          className="link"
                          onClick={() => setView("queue")}
                        >
                          Все задачи
                          <ArrowRight size={14} />
                        </button>
                      </div>
                      {jobs.slice(-3).map(renderJob)}
                      <div className="queue-preview-footer">
                        <span>
                          {completed.length} готово · {queued.length} ожидает
                        </span>
                        {active ? (
                          <button
                            className="stop"
                            disabled={
                              busy || state?.queue_status === "stopping"
                            }
                            onClick={() =>
                              void action(async () =>
                                accept(await api!.cancel()),
                              )
                            }
                          >
                            <Square size={12} />
                            Остановить очередь
                          </button>
                        ) : (
                          <button
                            className="primary"
                            disabled={!queued.length || busy}
                            onClick={() =>
                              void action(async () =>
                                accept(await api!.start()),
                              )
                            }
                          >
                            <Download size={15} />
                            Скачать всё
                          </button>
                        )}
                      </div>
                    </section>
                  )}
                </>
              ) : view === "queue" ? (
                <>
                  <div className="queue-toolbar">
                    <div
                      className="filters"
                      role="group"
                      aria-label="Статус задач"
                    >
                      {[
                        ["all", "Все"],
                        ["waiting", "В работе"],
                        ["ready", "Готовые"],
                        ["error", "Ошибки"],
                      ].map(([id, label]) => (
                        <button
                          key={id}
                          aria-pressed={filter === id}
                          onClick={() => setFilter(id)}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                    <button
                      className="subtle"
                      disabled={
                        busy ||
                        !jobs.some((job) =>
                          ["success", "error", "cancelled"].includes(
                            job.status,
                          ),
                        )
                      }
                      onClick={() =>
                        void action(async () => accept(await api!.clear()))
                      }
                    >
                      <Trash2 size={14} />
                      Убрать завершённые
                    </button>
                  </div>
                  <div className="queue-metrics">
                    <article>
                      <small>Ожидают</small>
                      <strong>{queued.length}</strong>
                    </article>
                    <article>
                      <small>Скачано</small>
                      <strong>{completed.length}</strong>
                    </article>
                    <article>
                      <small>С ошибкой</small>
                      <strong>{failed.length}</strong>
                    </article>
                    <article>
                      <small>Сохранено</small>
                      <strong>
                        {size(
                          completed.reduce((sum, job) => sum + job.size, 0),
                        )}
                      </strong>
                    </article>
                  </div>
                  {visibleJobs.length ? (
                    <div className="queue-list">
                      {visibleJobs.map(renderJob)}
                    </div>
                  ) : (
                    <div className="empty">
                      <Layers3 size={37} />
                      <h2>
                        {jobs.length
                          ? "Таких задач пока нет"
                          : "Очередь пока пуста"}
                      </h2>
                      <p>
                        Получите информацию по ссылке и добавьте видео в
                        очередь.
                      </p>
                      <button
                        className="primary"
                        onClick={() => setView("download")}
                      >
                        Новая загрузка
                      </button>
                    </div>
                  )}
                  <div className="queue-bottom">
                    <p>
                      {active
                        ? "Готовые файлы сохранятся при остановке."
                        : "Загрузка не перезаписывает существующие файлы."}
                    </p>
                    {active ? (
                      <button
                        className="stop"
                        disabled={busy || state?.queue_status === "stopping"}
                        onClick={() =>
                          void action(async () => accept(await api!.cancel()))
                        }
                      >
                        <Square size={13} />
                        Остановить очередь
                      </button>
                    ) : (
                      <button
                        className="primary"
                        disabled={!queued.length || busy}
                        onClick={() =>
                          void action(async () => accept(await api!.start()))
                        }
                      >
                        <Download size={16} />
                        Скачать всё
                      </button>
                    )}
                  </div>
                </>
              ) : view === "history" ? (
                <>
                  {state?.history.length ? (
                    <div className="history-list">
                      {state.history.map((link, index) => (
                        <article key={link}>
                          <span className="history-number">
                            {String(index + 1).padStart(2, "0")}
                          </span>
                          <div>
                            <strong>
                              {(() => {
                                try {
                                  return new URL(link).hostname;
                                } catch {
                                  return "Ссылка";
                                }
                              })()}
                            </strong>
                            <p title={link}>{link}</p>
                          </div>
                          <button
                            aria-label={`Открыть ссылку ${index + 1}`}
                            disabled={fetching || busy}
                            onClick={() => fetch(link)}
                          >
                            <ArrowRight size={16} />
                          </button>
                        </article>
                      ))}
                    </div>
                  ) : (
                    <div className="empty">
                      <History size={37} />
                      <h2>Здесь будут ваши ссылки</h2>
                      <p>
                        История пополнится после получения информации о видео.
                      </p>
                    </div>
                  )}
                  <p className="history-note">
                    До 10 последних ссылок. История хранится локально и
                    сохраняется между запусками.
                  </p>
                </>
              ) : (
                <>
                  <section className="info-card">
                    <ShieldCheck size={26} />
                    <div>
                      <h2>Скачивание на ваш компьютер</h2>
                      <p>
                        Приложение получает данные у источника видео и сохраняет
                        результат в выбранную папку. Ваши файлы не отправляются
                        в облако.
                      </p>
                    </div>
                  </section>
                  <section className="tool-list">
                    <h2>Готовность инструментов</h2>
                    {[
                      [
                        "Загрузчик",
                        data?.health.yt_dlp || "Недоступен",
                        !!data,
                      ],
                      [
                        "FFmpeg",
                        data?.health.ffmpeg ? "Доступен" : "Не найден в PATH",
                        !!data?.health.ffmpeg,
                      ],
                      [
                        "JavaScript для YouTube",
                        data?.health.js_runtime.join(", ") ||
                          "Не найден в PATH",
                        !!data?.health.js_runtime.length,
                      ],
                      [
                        "Компонент YouTube",
                        data?.health.ejs
                          ? "Включён в приложение"
                          : "Недоступен",
                        !!data?.health.ejs,
                      ],
                    ].map(([name, detail, ok]) => (
                      <div key={String(name)}>
                        <span>{name}</span>
                        <strong className={ok ? "available" : "unavailable"}>
                          {detail}
                        </strong>
                      </div>
                    ))}
                  </section>
                  <p className="tools-help">
                    Для MP3 и объединения видео со звуком нужен FFmpeg. Для
                    YouTube может понадобиться Node.js 22+ или Deno в PATH.
                    После установки перезапустите FluxGrab. Python для готовой
                    сборки отдельно не нужен.
                  </p>
                  <button
                    disabled={busy}
                    onClick={() =>
                      void action(async () => {
                        await boot();
                      })
                    }
                  >
                    <RotateCcw size={15} />
                    Проверить инструменты
                  </button>
                </>
              )}
            </main>
            {view === "download" && (
              <aside className="options">
                <div className="panel-title">
                  <span>Параметры загрузки</span>
                  <Settings2 size={17} />
                </div>
                {isMts ? (
                  <section className="mts-options">
                    <span className="source-badge">МТС Линк / Webinar</span>
                    <h3>Запись целиком</h3>
                    <p>
                      Сохраним доступные дорожки, соберём видео и звук с учётом
                      времени начала. Если аудио сохранится несколькими файлами,
                      все будут в результатах.
                    </p>
                    <div>
                      <FileVideo size={17} />
                      <span>
                        {info.video_tracks == null
                          ? "Видео: уточним при загрузке"
                          : `Видеодорожек: ${info.video_tracks}`}
                      </span>
                    </div>
                    <div>
                      <FileAudio size={17} />
                      <span>
                        {info.audio_tracks == null
                          ? "Аудио: уточним при загрузке"
                          : `Аудиодорожек: ${info.audio_tracks}`}
                      </span>
                    </div>
                    <p className="hint">
                      Ссылки МТС с доступом не добавляются в историю. Для сборки
                      нужны FFmpeg и FFprobe.
                    </p>
                    {(!data?.health.ffmpeg || !data?.health.ffprobe) && (
                      <div className="warning">
                        Нужны FFmpeg и FFprobe в PATH.
                      </div>
                    )}
                  </section>
                ) : (
                  <>
                    <h3>Что сохранить</h3>
                    <div
                      className="mode-options"
                      role="group"
                      aria-label="Режим загрузки"
                    >
                      <button
                        aria-pressed={mode === "video"}
                        onClick={() => setMode("video")}
                        disabled={busy}
                      >
                        <FileVideo size={20} />
                        <span>
                          <strong>Видео со звуком</strong>
                          <small>Лучшее доступное качество</small>
                        </span>
                        <i />
                      </button>
                      <button
                        aria-pressed={mode === "audio"}
                        onClick={() => setMode("audio")}
                        disabled={busy}
                      >
                        <Music2 size={20} />
                        <span>
                          <strong>Только аудио</strong>
                          <small>MP3 · 192 кбит/с</small>
                        </span>
                        <i />
                      </button>
                    </div>
                    <h3>Качество</h3>
                    <label>
                      Доступный формат
                      <select
                        aria-label="Доступный формат"
                        value={formatId}
                        disabled={!info || fetching || busy}
                        onChange={(e) => {
                          setFormatId(e.target.value);
                          setAdded(false);
                        }}
                      >
                        <option value="">
                          {mode === "audio"
                            ? "Лучший аудиопоток"
                            : data?.health.ffmpeg
                              ? "Лучшее качество · автоматически"
                              : "Готовый файл · без объединения"}
                        </option>
                        {formats.map((item) => (
                          <option key={item.format_id} value={item.format_id}>
                            {item.label}
                          </option>
                        ))}
                      </select>
                    </label>
                    <p className="hint">
                      {mode === "audio"
                        ? "Звук будет извлечён и сохранён в MP3."
                        : selected && !selected.has_audio
                          ? "К этому видеопотоку добавим лучший доступный звук."
                          : "Автовыбор подберёт качество по доступным форматам источника."}
                    </p>
                    {needsFfmpeg && !data?.health.ffmpeg && (
                      <div className="warning">
                        Для выбранного варианта нужен FFmpeg в PATH.
                      </div>
                    )}
                  </>
                )}
                <h3>Куда сохранить</h3>
                <section className="destination">
                  <FolderOpen size={18} />
                  <p title={data?.preferences.output}>
                    {data?.preferences.output || "Выберите папку"}
                  </p>
                  <button
                    disabled={busy}
                    onClick={() =>
                      void action(async () => {
                        const output = await api!.pickOutput();
                        if (output)
                          setData((old) =>
                            old
                              ? {
                                  ...old,
                                  preferences: { ...old.preferences, output },
                                }
                              : old,
                          );
                      })
                    }
                  >
                    Изменить папку
                  </button>
                </section>
                <button
                  className="primary add-button"
                  onClick={add}
                  disabled={busy || !canAdd}
                >
                  <Plus size={17} />В очередь
                </button>
                <p className="add-note">
                  Добавьте несколько видео, затем нажмите «Скачать всё».
                </p>
                <div className="options-note">
                  <ShieldCheck size={15} />
                  <p>
                    Готовые файлы не перезаписываются. После отмены временные
                    данные удаляются.
                  </p>
                </div>
              </aside>
            )}
          </div>
        )}
        <footer>
          <span>
            <i />
            {fetching
              ? "Получаем информацию"
              : state?.queue_status === "stopping"
                ? "Останавливаем загрузку"
                : active
                  ? "Очередь выполняется"
                  : completed.length
                    ? "Готовые файлы сохранены"
                    : "Готов к работе"}
          </span>
          <button
            disabled={!data || busy}
            onClick={() =>
              void action(async () => {
                await api!.openOutput();
              })
            }
          >
            <FolderOpen size={13} />
            Папка загрузок
          </button>
        </footer>
      </div>
    </div>
  );
}
