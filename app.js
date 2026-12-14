"use strict";

const ui = id => document.getElementById(id);
const api = "https://api.github.com/repos/PirsUa/iptv-editor/contents/config.json";
const draftKey = "pirsua-iptv-draft-v1";
const pageSize = 24;
let config, catalog, sourceStatus, sourceById, channelByKey, aliasIndex, baseSha, pageSha, page = 0;
let syncSource;

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function button(label, action) {
  const node = element("button", label);
  node.type = "button";
  node.addEventListener("click", action);
  return node;
}

function options(select, entries, value) {
  select.replaceChildren(...entries.map(([key, label]) => new Option(label, key)));
  if (entries.some(([key]) => key === value)) select.value = value;
}

function status(message) {
  ui("status").textContent = message;
}

function changed() {
  try {
    localStorage.setItem(draftKey, JSON.stringify({ baseSha, pageSha, config }));
    status("Черновик сохранён в браузере. Опубликуйте, чтобы обновить ссылку M3U.");
  } catch {
    status("Черновик открыт в этой вкладке. Опубликуйте перед закрытием.");
  }
  render();
}

function imageUrl(value) {
  try {
    const url = new URL(value);
    if (["http:", "https:"].includes(url.protocol) && !url.username && !url.password) return url.href;
  } catch { /* Invalid or missing image URL. */ }
  return "";
}

function sourceLogo(channel) {
  return channel?.meta.match(/^#EXTINF:(?:[^",]|"[^"]*")*?\stvg-logo="([^"]*)"/i)?.[1];
}

function row(name, detail, actions, className = "row", logo) {
  const item = element("div", undefined, className);
  const label = element("div");
  label.append(element("strong", name));
  if (detail) label.append(element("small", detail));
  const controls = element("div", undefined, "actions");
  controls.append(...actions);
  const display = element("div", undefined, "channel-label");
  const image = imageUrl(logo);
  if (image) {
    const icon = element("img", undefined, "channel-logo");
    icon.alt = "";
    icon.loading = "lazy";
    icon.referrerPolicy = "no-referrer";
    icon.addEventListener("error", () => icon.remove(), { once: true });
    icon.src = image;
    display.append(icon);
  }
  display.append(label);
  item.append(display, controls);
  return item;
}

function aliases(key) {
  try {
    const [source, id, name] = JSON.parse(key);
    return id ? [[source, id, name], [source, id, null]] : [[source, "", name]];
  } catch {
    return [];
  }
}

function resolve(key) {
  if (channelByKey.has(key)) return channelByKey.get(key);
  for (const alias of aliases(key)) {
    const matches = aliasIndex.get(JSON.stringify(alias));
    if (matches?.length === 1) return matches[0];
  }
}

function renderCatalog() {
  const search = ui("search").value.trim().toLowerCase();
  const source = ui("filter").value;
  const added = new Set(config.selected.map(item => resolve(item.key)?.key ?? item.key));
  const matches = catalog.filter(channel => sourceById.has(channel.source) &&
    (!source || source === channel.source) &&
    [channel.name, channel.group].some(value => value.toLowerCase().includes(search)));
  const pages = Math.max(1, Math.ceil(matches.length / pageSize));
  page = Math.min(page, pages - 1);
  const rows = matches.slice(page * pageSize, (page + 1) * pageSize).map(channel => {
    const isAdded = added.has(channel.key);
    const add = button(isAdded ? "Добавлен" : "Добавить", () => editChannel(channel));
    add.setAttribute("aria-label", (isAdded ? "Добавлен " : "Добавить ") + channel.name);
    add.disabled = isAdded || !config.groups.length;
    return row(channel.name, [sourceById.get(channel.source).name, channel.group].filter(Boolean).join(" · "), [button("Смотреть", () => openPreview(channel.name, channel.url)), add], "row", sourceLogo(channel));
  });
  ui("catalog").replaceChildren(...(rows.length ? rows : [element("p", "Каналы не найдены.", "muted")]));
  ui("page").textContent = matches.length ? `${page + 1} / ${pages} · ${matches.length} каналов` : "0 каналов";
  ui("previous").disabled = page === 0;
  ui("next").disabled = page >= pages - 1;
}

let hlsScript;
let hlsPlayer;
let previewSession = 0;
let previewTimeout;

function loadHls() {
  if (!hlsScript) {
    hlsScript = new Promise((resolve, reject) => {
      const script = element("script");
      script.src = "hls-1.6.18.min.js";
      script.onload = () => resolve(window.Hls);
      script.onerror = () => {
        hlsScript = undefined;
        script.remove();
        reject(new Error("Не удалось загрузить HLS-плеер."));
      };
      document.head.append(script);
    });
  }
  return hlsScript;
}

function stopPreview() {
  previewSession += 1;
  clearTimeout(previewTimeout);
  hlsPlayer?.destroy();
  hlsPlayer = undefined;
  const video = ui("preview-video");
  video.onplaying = null;
  video.onerror = null;
  video.pause();
  video.removeAttribute("src");
  video.load();
}

async function openPreview(name, stream) {
  stopPreview();
  const session = previewSession;
  const dialog = ui("preview-dialog");
  const video = ui("preview-video");
  const message = ui("preview-status");
  ui("preview-title").textContent = name;
  ui("preview-url").value = stream;
  ui("preview-copy").textContent = "Скопировать URL";
  video.hidden = true;
  message.textContent = "Открываю поток…";
  dialog.showModal();

  let url;
  try { url = new URL(stream); } catch { /* Some IPTV URL formats require an external player. */ }
  if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    message.textContent = "Для просмотра в браузере нужен HTTPS-поток. Скопируйте URL, чтобы открыть его в VLC.";
    return;
  }
  const tryHttps = url.protocol === "http:";
  if (tryHttps) {
    url.protocol = "https:";
    message.textContent = "Проверяю HTTPS-версию потока…";
  }
  video.hidden = false;
  const fail = () => {
    if (session !== previewSession || !dialog.open) return;
    stopPreview();
    video.hidden = true;
    message.textContent = tryHttps
      ? "HTTPS-версия потока не открылась. Скопируйте исходный HTTP-адрес для VLC."
      : "Поток не удалось открыть. Сервер может блокировать браузер или использовать неподдерживаемый формат. Попробуйте VLC.";
  };
  const play = () => {
    if (session !== previewSession || !dialog.open) return;
    video.play().catch(error => {
      if (session !== previewSession || !dialog.open) return;
      if (error.name === "NotAllowedError") message.textContent = "Нажмите кнопку воспроизведения в плеере.";
      else if (error.name !== "AbortError") fail();
    });
  };
  video.onplaying = () => {
    clearTimeout(previewTimeout);
    message.textContent = "";
  };
  video.onerror = fail;
  if (tryHttps) previewTimeout = setTimeout(fail, 15000);
  if (/\.(mp4|webm|ogg|mp3|m4a)$/i.test(url.pathname) || video.canPlayType("application/vnd.apple.mpegurl")) {
    video.src = url.href;
    play();
    return;
  }

  try {
    const Hls = await loadHls();
    if (session !== previewSession || !dialog.open) return;
    if (!Hls?.isSupported()) return fail();
    hlsPlayer = new Hls({ enableWorker: false });
    hlsPlayer.on(Hls.Events.ERROR, (_event, data) => { if (data.fatal) fail(); });
    hlsPlayer.on(Hls.Events.MANIFEST_PARSED, play);
    hlsPlayer.attachMedia(video);
    hlsPlayer.loadSource(url.href);
  } catch {
    fail();
  }
}

ui("preview-dialog").addEventListener("close", stopPreview);
ui("preview-copy").onclick = async () => {
  const input = ui("preview-url");
  try {
    await navigator.clipboard.writeText(input.value);
    ui("preview-copy").textContent = "URL скопирован";
  } catch {
    input.focus();
    input.select();
  }
};

function move(items, item, neighbor) {
  const from = items.indexOf(item);
  const to = items.indexOf(neighbor);
  [items[from], items[to]] = [items[to], items[from]];
  changed();
}

function orderButtons(items, index, action) {
  return [-1, 1].map(step => {
    const control = button(step < 0 ? "Выше" : "Ниже", () => action(items[index + step]));
    control.disabled = index + step < 0 || index + step >= items.length;
    return control;
  });
}

function render() {
  sourceById = new Map(config.sources.map(source => [source.id, source]));
  options(ui("filter"), [["", "Все источники"], ...config.sources.map(s => [s.id, s.name])], ui("filter").value);
  ui("sources").replaceChildren(...config.sources.map(source => {
    const states = { ok: "обновлён", cached: "из кэша", unavailable: "недоступен" };
    const detail = `${source.url} · ${states[sourceStatus.sources[source.id]] ?? "ожидает обновления"}`;
    return row(source.name, detail, [
      button("Синхронизировать", () => openPublish(source)),
      button("Изменить", () => editSource(source))
    ]);
  }));

  const groups = config.groups.map((group, index) => {
    const wrapper = element("div");
    const members = config.selected.filter(item => item.group === group);
    const actions = orderButtons(config.groups, index, other => move(config.groups, group, other));
    actions.push(button("Изменить", () => editGroup(group)));
    const remove = button("Удалить", () => {
      config.groups.splice(index, 1);
      changed();
    });
    remove.disabled = members.length > 0;
    actions.push(remove);
    wrapper.append(row(group, `${members.length} каналов`, actions, "group-head"));
    members.forEach((item, memberIndex) => {
      const channel = resolve(item.key);
      const detail = item.url ? "URL задан вручную" : (channel ? sourceById.get(channel.source)?.name : "Нет в каталоге");
      const controls = orderButtons(members, memberIndex, other => move(config.selected, item, other));
      const stream = item.url || channel?.url;
      if (stream) controls.unshift(button("Смотреть", () => openPreview(item.name || channel?.name || "Канал", stream)));
      controls.push(button("Изменить", () => editChannel(channel, item)));
      controls.push(button("Удалить", () => {
        config.selected.splice(config.selected.indexOf(item), 1);
        changed();
      }));
      wrapper.append(row(item.name || channel?.name || "Канал", detail, controls, "row", item.logo || sourceLogo(channel)));
    });
    return wrapper;
  });
  ui("groups").replaceChildren(...(groups.length ? groups : [element("p", "Создайте группу, чтобы добавить каналы.", "muted")]));
  ui("count").textContent = config.selected.length;
  renderCatalog();
}

function field(name, label, value = "", type = "text") {
  const input = element("input");
  input.name = name;
  input.type = type;
  input.value = value;
  if (type === "text") input.maxLength = 100;
  return [label, input];
}

function edit(title, fields, save) {
  ui("edit-title").textContent = title;
  ui("edit-error").textContent = "";
  ui("edit-fields").replaceChildren(...fields.map(([label, input]) => {
    const wrapper = element("label", label);
    wrapper.append(input);
    return wrapper;
  }));
  ui("edit-form").onsubmit = event => {
    event.preventDefault();
    try {
      save(new FormData(event.currentTarget));
      ui("edit-dialog").close();
      changed();
    } catch (error) {
      ui("edit-error").textContent = error.message;
    }
  };
  ui("edit-dialog").showModal();
}

function value(data, name) {
  return data.get(name).trim();
}

function groupName(data, current) {
  const name = value(data, "name");
  if (!name || config.groups.some(group => group !== current && group === name)) {
    throw new Error("Введите уникальное название группы.");
  }
  return name;
}

function editGroup(group) {
  edit("Название группы", [field("name", "Название", group)], data => {
    const name = groupName(data, group);
    config.groups[config.groups.indexOf(group)] = name;
    config.selected.filter(item => item.group === group).forEach(item => { item.group = name; });
  });
}

function editChannel(channel, item) {
  const group = element("select");
  group.name = "group";
  options(group, config.groups.map(name => [name, name]), item?.group);
  edit(item ? "Изменить канал" : channel.name, [
    field("name", "Название (пусто — из источника)", item?.name),
    ["Группа", group],
    field("url", "URL потока (пусто — из источника)", item?.url),
    field("logo", "URL логотипа (пусто — из источника)", item?.logo, "url")
  ], data => {
    const url = value(data, "url");
    if (url && !/^(https?|rtsp|rtmp|udp|rtp):\/\/\S+$/i.test(url)) {
      throw new Error("Введите полный URL потока.");
    }
    const selection = { key: item?.key ?? channel.key, group: value(data, "group") };
    const name = value(data, "name");
    if (name) selection.name = name;
    if (url) selection.url = url;
    const logo = value(data, "logo");
    if (logo) {
      selection.logo = imageUrl(logo);
      if (!selection.logo) throw new Error("Введите публичную HTTP(S) ссылку на логотип.");
    }
    if (item) config.selected[config.selected.indexOf(item)] = selection;
    else config.selected.push(selection);
  });
}

function sourceFields(data) {
  const name = value(data, "name");
  const entered = value(data, "url");
  const url = new URL(entered.replace(/^https:\/\/github\.com\/([^/]+\/[^/]+)\/blob\//, "https://raw.githubusercontent.com/$1/"));
  if (!name || !["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    throw new Error("Введите название и публичный HTTP(S) URL.");
  }
  return { name, url: url.href };
}

function editSource(source) {
  const fields = [field("name", "Название", source.name), field("url", "URL", source.url, "url")];
  const remove = element("input");
  remove.type = "checkbox";
  remove.name = "remove";
  edit("Изменить источник", [...fields, ["Удалить источник", remove]], data => {
    if (data.has("remove")) {
      if (config.selected.some(item => aliases(item.key)[0]?.[0] === source.id)) {
        throw new Error("Сначала уберите каналы источника из своего плейлиста.");
      }
      config.sources = config.sources.filter(other => other !== source);
    } else {
      Object.assign(source, sourceFields(data));
    }
  });
}

async function read(path, mode = "json") {
  const response = await fetch(path, { cache: "no-cache" });
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
  return response[mode]();
}

async function gitSha(value) {
  const prefix = new TextEncoder().encode(`blob ${value.byteLength}\0`);
  const bytes = new Uint8Array(prefix.length + value.byteLength);
  bytes.set(prefix);
  bytes.set(new Uint8Array(value), prefix.length);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-1", bytes));
  return Array.from(hash, byte => byte.toString(16).padStart(2, "0")).join("");
}

function indexCatalog(channels) {
  channelByKey = new Map();
  aliasIndex = new Map();
  for (const channel of channels) {
    if (channelByKey.has(channel.key)) continue;
    channelByKey.set(channel.key, channel);
    for (const alias of aliases(channel.key)) {
      const key = JSON.stringify(alias);
      if (!aliasIndex.has(key)) aliasIndex.set(key, []);
      aliasIndex.get(key).push(channel);
    }
  }
  catalog = [...channelByKey.values()];
}

async function start() {
  try {
    const [bytes, channels, sync] = await Promise.all([
      read("config.json", "arrayBuffer"), read("catalog.json"), read("status.json")
    ]);
    sourceStatus = sync;
    pageSha = await gitSha(bytes);
    baseSha = pageSha;
    config = JSON.parse(new TextDecoder().decode(bytes));
    let draft;
    try { draft = JSON.parse(localStorage.getItem(draftKey)); } catch { /* Storage is optional. */ }
    const resumeDraft = draft && draft.pendingSha !== pageSha &&
      [draft.baseSha, draft.pageSha].includes(pageSha);
    if (resumeDraft) {
      config = draft.config;
      baseSha = draft.baseSha;
    } else if (draft?.pendingSha === pageSha) {
      try { localStorage.removeItem(draftKey); } catch { /* Storage is optional. */ }
    } else if (draft) {
      status("На сайте новая версия. Старый черновик остался в браузере до следующего изменения.");
    }
    indexCatalog(channels);
    render();
    ui("editor").disabled = false;
    ui("publish").disabled = false;
    if (!draft || draft.pendingSha === pageSha) {
      status(sync.missing ? `В источниках отсутствуют каналы: ${sync.missing}.` : "Каталог загружен. Изменения вступят в силу после публикации.");
    } else if (resumeDraft) {
      status(draft.pendingSha ? "Изменения отправлены. GitHub Pages обновится после сборки." : "Открыт черновик из браузера.");
    }
  } catch (error) {
    status(`Не удалось загрузить редактор. Обновите страницу. ${error.message}`);
  }
}

ui("search").addEventListener("input", () => { page = 0; renderCatalog(); });
ui("filter").addEventListener("change", () => { page = 0; renderCatalog(); });
ui("previous").onclick = () => { page -= 1; renderCatalog(); };
ui("next").onclick = () => { page += 1; renderCatalog(); };

ui("group-form").onsubmit = event => {
  event.preventDefault();
  try {
    config.groups.push(groupName(new FormData(event.currentTarget)));
    event.currentTarget.reset();
    changed();
  } catch (error) {
    status(error.message);
  }
};
ui("source-form").onsubmit = event => {
  event.preventDefault();
  try {
    config.sources.push({ id: crypto.randomUUID(), ...sourceFields(new FormData(event.currentTarget)) });
    event.currentTarget.reset();
    changed();
  } catch (error) {
    status(error.message);
  }
};

for (const control of document.querySelectorAll("[data-close]")) {
  control.onclick = () => ui(control.dataset.close).close();
}
function openPublish(source) {
  syncSource = source;
  ui("publish-title").textContent = source ? `Синхронизировать: ${source.name}` : "Опубликовать плейлист";
  ui("publish-submit").textContent = source ? "Синхронизировать" : "Опубликовать";
  ui("publish-info").textContent = source
    ? "GitHub сохранит текущий черновик и обновит все источники. Каталог обновится автоматически."
    : "После сохранения GitHub Actions обновит публичный M3U.";

  ui("publish-error").textContent = "";
  ui("publish-dialog").showModal();
}
ui("publish").onclick = () => openPublish();
ui("publish-dialog").addEventListener("cancel", event => {
  if (ui("publish-form").querySelector(".primary").disabled) event.preventDefault();
});
ui("publish-dialog").addEventListener("close", () => ui("publish-form").reset());
ui("publish-form").onsubmit = async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const token = value(new FormData(form), "token");
  const submit = form.querySelector(".primary");
  const cancel = form.querySelector("[data-close]");
  const headers = { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" };
  submit.disabled = true;
  cancel.disabled = true;
  try {
    const source = syncSource;
    const syncRequest = source ? crypto.randomUUID() : null;
    const published = syncRequest ? { ...config, syncRequest } : config;
    const bytes = new TextEncoder().encode(JSON.stringify(published, null, 2) + "\n");
    const pendingSha = await gitSha(bytes);
    const current = await fetch(api, { headers, cache: "no-store" });
    if (!current.ok) throw new Error(`GitHub отклонил чтение (HTTP ${current.status}). Проверьте токен.`);
    const { sha } = await current.json();
    if (sha !== baseSha && sha !== pendingSha) {
      throw new Error("Конфигурация на GitHub уже изменилась. Дождитесь публикации Pages и обновите страницу.");
    }
    if (sha !== pendingSha) {
      let binary = "";
      for (const byte of bytes) binary += String.fromCharCode(byte);
      const response = await fetch(api, {
        method: "PUT",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ message: source ? "Synchronize IPTV sources" : "Update IPTV playlist", content: btoa(binary), sha, branch: "main" })
      });
      if (!response.ok) throw new Error(`GitHub отклонил запись (HTTP ${response.status}). Проверьте права и версию конфигурации.`);
    }
    config = published;
    try { localStorage.setItem(draftKey, JSON.stringify({ baseSha: pendingSha, pageSha, pendingSha, config })); } catch { /* Storage is optional. */ }
    baseSha = pendingSha;
    ui("publish-dialog").close();
    if (source) {
      status(`${source.name}: синхронизация запущена. Жду обновления каталога…`);
      void waitForSync(source, syncRequest, pendingSha);
    } else {
      status("Изменения отправлены. GitHub Pages обновится после сборки.");
    }
  } catch (error) {
    ui("publish-error").textContent = error.message;
  } finally {
    submit.disabled = false;
    cancel.disabled = false;
    form.elements.token.value = "";
  }
};

async function waitForSync(source, request, sha) {
  for (let attempt = 0; attempt < 24; attempt += 1) {
    await new Promise(resolve => setTimeout(resolve, 5000));
    if (baseSha !== sha) return;
    try {
      const sync = await read(`status.json?sync=${request}`);
      if (sync.syncRequest !== request) continue;
      const channels = await read(`catalog.json?sync=${request}`);
      if (baseSha !== sha) return;
      sourceStatus = sync;
      indexCatalog(channels);
      page = 0;
      ui("search").value = "";
      ui("filter").value = source.id;
      render();
      const count = sync.counts[source.id] ?? 0;
      const messages = {
        ok: `каналов в каталоге: ${count}.`,
        cached: `источник недоступен. Показан кэш: ${count} каналов.`,
        unavailable: "источник недоступен или не содержит каналов."
      };
      status(`${source.name}: ${messages[sync.sources[source.id]] ?? "источник отсутствует."}`);
      return;
    } catch { /* GitHub Pages may be between deployments. */ }
  }
  if (baseSha === sha) status("Каталог ещё не обновился. Проверьте GitHub Actions и перезагрузите страницу после сборки.");
}

void start();
