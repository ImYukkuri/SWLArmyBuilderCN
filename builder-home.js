/* Faction selection, saved rosters and navigation around the shared editor. */
let collection = { version: 1, records: [] },
  activeRecord = null,
  lastSavedRoster = "",
  deletedRecord = null;
let navigationRevision = 0;
const rosterFingerprint = (record) => JSON.stringify([record.name, record.factionId, record.army]);
function replaceRoute(hash) {
  const previous = location.hash;
  history.replaceState(null, '', BuilderShare.route(location.href, hash));
  BuilderOverlays.replaceRoute(previous);
}

function initializeLibrary() {
  try {
    collection = BuilderLibrary.migrate(localStorage, data, uid, new Date().toISOString());
    setStatus("");
  } catch (error) {
    setStatus("已保存军表读取失败：" + error.message + " 原有记录未被覆盖。", true);
    try {
      collection = BuilderLibrary.read(localStorage);
    } catch (_) {}
  }
  renderFactionChoices();
}

function renderFactionChoices() {
  const list = $("#faction-choices");
  list.replaceChildren();
  const representatives = {
    1: "Luke Skywalker",
    2: "Darth Vader",
    4: "Anakin Skywalker",
    5: "General Grievous",
    9: "Maul",
  };
  const fixedPortraits = {
    8: "assets/portraits/mercenary-clan-covert-din-djarin-covert-238925ead61a93f68b85.webp",
  };
  for (const faction of BuilderLibrary.FACTIONS) {
    const button = node("button", "faction-choice");
    button.dataset.faction = faction.id;
    button.style.setProperty("--faction-color", faction.color);
    button.setAttribute("aria-label", "新建" + faction.name + "军表");
    let portrait = fixedPortraits[faction.id];
    if (!portrait) {
      const available = Object.values(data.units).filter(
        (u) => !u.isCounterpart && u.usage !== "counterpart" && rankOf(u, faction.id) != null,
      );
      const representative =
        available.find((u) => u.name?.en === representatives[faction.id]) ||
        available.find((u) => isUnique(u)) ||
        available[0];
      portrait = representative?.assets?.portrait;
    }
    if (portrait) {
      const image = node("img", "faction-portrait");
      image.src = assetPath(portrait);
      image.alt = "";
      image.loading = "lazy";
      button.append(image);
    }
    const text = node("span", "faction-choice-text");
    text.append(node("strong", null, faction.name), node("span", null, faction.en));
    button.append(text, node("span", "faction-create", "＋ 新建军表"));
    button.onclick = () => createRoster(faction.id);
    list.append(button);
  }
}

function createRoster(factionId) {
  const name = BuilderLibrary.faction(factionId, data).name + "军表";
  const record = BuilderLibrary.create(factionId, name, data, uid, new Date().toISOString());
  openRoster(record);
}

function openRoster(record) {
  navigationRevision++;
  closeEditorPanels();
  activeRecord = structuredClone(record);
  army = BuilderLibrary.normalize(record.army);
  data = data._source || data;
  UpgradeFaces.normalizeArmy(army, data);
  data = RulesCore.resolveArmyData(army, data);
  BuilderModel.migrateSlots(army, data);
  activeRecord.army = army;
  lastSavedRoster = collection.records.some(
    (r) => r.id === record.id && rosterFingerprint(r) === rosterFingerprint(activeRecord),
  )
    ? rosterFingerprint(activeRecord)
    : "";
  browser = null;
  cardView.expanded.clear();
  cardView.largeExpanded.clear();
  cardView.tags.clear();
  cardView.commandCollapsed.clear();
  cardView.applyAll = false;
  cardView.explanations = false;
  $("#open-explanations").checked = false;
  $("#library-page").hidden = true;
  $("#editor-page").hidden = false;
  $("#save-state").textContent = activeRecord.status === "draft" ? "草稿 · 自动保存" : "已保存";
  $("#save-state").classList.remove("error");
  $("#save-roster").textContent = activeRecord.status === "draft" ? "正式保存" : "保存修改";
  replaceRoute(BuilderShare.rosterRoute(activeRecord));
  $('#roster-share-status').textContent = '';
  setStatus("");
  render();
  window.scrollTo(0, 0);
  // Only the roster content is saved; opening a candidate panel is view state.
  $("#rank-bar").querySelector("button")?.focus({ preventScroll: true });
}

function saveActiveRoster({promote = false} = {}) {
  if (!activeRecord || !army) return true;
  activeRecord.name =
    activeRecord.name.trim() || BuilderLibrary.faction(activeRecord.factionId, data).name + "军表";
  activeRecord.army = army;
  const signature = rosterFingerprint(activeRecord);
  if (!promote && signature === lastSavedRoster) return true;
  const now = new Date().toISOString();
  try {
    if (promote) {
      const result = BuilderLibrary.promoteDraft(localStorage, activeRecord, now);
      collection = result.collection;
      activeRecord = result.record;
      replaceRoute(BuilderShare.rosterRoute(activeRecord));
    } else {
      const wasFormal = activeRecord.status !== "draft";
      const candidate = {
        ...activeRecord,
        ...(wasFormal ? {id:uid(), sourceRecordId:activeRecord.id, createdAt:now} : {}),
        status:"draft",
        updatedAt:now,
      };
      collection = BuilderLibrary.writeDraft(localStorage, candidate);
      activeRecord = candidate;
      if (wasFormal) replaceRoute(BuilderShare.rosterRoute(activeRecord));
    }
    lastSavedRoster = signature;
    $("#save-state").textContent = activeRecord.status === "draft" ? "草稿 · 自动保存" : "已保存";
    $("#save-state").classList.remove("error");
    $("#save-roster").textContent = activeRecord.status === "draft" ? "正式保存" : "保存修改";
    return true;
  } catch (error) {
    $("#save-state").textContent = "保存失败";
    $("#save-state").classList.add("error");
    setStatus("军表未能保存到浏览器：" + error.message + "。当前修改仍保留在编辑器中。", true);
    return false;
  }
}

function closeEditorPanels() {
  BuilderOverlays.reset();
  window.BuilderSticky?.reset();
  browser = null;
  hideRule(false);
  renderBrowser();
  for (const dialog of document.querySelectorAll("dialog[open]")) dialog.close();
}

function showLibrary() {
  navigationRevision++;
  if (activeRecord && !$("#points-limit").reportValidity()) return;
  if (activeRecord && !saveActiveRoster()) {
    replaceRoute(BuilderShare.rosterRoute(activeRecord));
    return;
  }
  closeEditorPanels();
  activeRecord = null;
  army = null;
  data = data._source || data;
  lastSavedRoster = "";
  $("#editor-page").hidden = true;
  $("#library-page").hidden = false;
  replaceRoute('#home');
  document.documentElement.style.removeProperty("--faction");
  try {
    collection = BuilderLibrary.read(localStorage);
  } catch (error) {
    setStatus("军表列表读取失败：" + error.message, true);
  }
  renderSavedRosters();
  window.scrollTo(0, 0);
}

async function navigateLibrary() {
  if (!data) return;
  const revision = ++navigationRevision, href = location.href;
  try {
    const shared = BuilderShare.request(href);
    if (shared) {
      setStatus('正在读取分享军表…');
      const value = await BuilderShare.readRequest(shared);
      if (revision !== navigationRevision || location.href !== href) return;
      const source = data._source || data;
      const {record} = BuilderTransfer.readNative(value, source, uid, new Date().toISOString());
      // Validate before saving, but retain all cards even if the composition is illegal.
      RulesCore.validateArmy(record.army, source);
      if (activeRecord && !saveActiveRoster()) return;
      record.status = "draft";
      collection = BuilderLibrary.writeDraft(localStorage, record);
      openRoster(record);
      setStatus('已从分享链接导入：' + record.name);
      return;
    }
    const {id, factionId} = BuilderShare.navigation(location.hash);
    if (id) {
      const record = collection.records.find(r => r.id === id);
      if (record) {openRoster(record); return;}
      showLibrary();
      setStatus('此地址对应的军表未保存在当前浏览器，请使用“分享链接”跨设备打开。', true);
      return;
    }
    if (factionId != null) {createRoster(factionId); return;}
    showLibrary();
  } catch (error) {
    if (revision !== navigationRevision || location.href !== href) return;
    // Leave a failed share code in the address for retry; do not create a partial roster.
    if (!activeRecord) {
      $('#editor-page').hidden = true;
      $('#library-page').hidden = false;
      renderSavedRosters();
    }
    setStatus('军表链接读取失败：' + error.message, true);
  }
}

function renderSavedRosters() {
  const list = $("#saved-rosters");
  const draftList = $("#draft-rosters");
  list.replaceChildren();
  draftList.replaceChildren();
  const formal = collection.records.filter(record => record.status !== "draft");
  const drafts = collection.records.filter(record => record.status === "draft");
  $("#saved-count").textContent = String(formal.length);
  $("#draft-count").textContent = String(drafts.length);
  const search = $("#saved-search").value.trim().toLocaleLowerCase();
  const records = [...collection.records].sort((a, b) =>
    Number(a.status === "draft") - Number(b.status === "draft") ||
    String(b.updatedAt).localeCompare(String(a.updatedAt)),
  );
  for (const record of records) {
    const faction = BuilderLibrary.faction(record.factionId, data);
    if (
      search &&
      ![record.name, faction.name, faction.en].join(" ").toLocaleLowerCase().includes(search)
    )
      continue;
    const article = node("article", "saved-roster");
    article.dataset.id = record.id;
    article.classList.toggle("is-draft", record.status === "draft");
    article.style.setProperty("--faction-color", faction.color);
    const open = node("button", "saved-roster-main");
    open.setAttribute("aria-label", "打开军表 " + record.name);
    const title = node("span", "saved-roster-title");
    title.append(node("b", null, record.name), node("span", null, faction.name));
    if (record.status === "draft") title.append(node("span","roster-status","草稿"));
    const bf =
      record.army.armyId === record.factionId
        ? "无战斗部队"
        : named(data.defs.armies.find((a) => a.id === record.army.armyId)?.name) || "原军队配置";
    const date = new Date(record.updatedAt);
    const stamp = Number.isNaN(date.getTime())
      ? ""
      : date.toLocaleString("zh-CN", {
          month: "short",
          day: "numeric",
          hour: "2-digit",
          minute: "2-digit",
        });
    title.append(node("small", null, bf + (stamp ? " · " + stamp : "")));
    const numbers = node("span", "saved-roster-numbers");
    const total = RulesCore.validateArmy(record.army, data).effectivePoints;
    const points = node("span", "saved-points");
    points.append(
      node("b", null, total),
      node("small", null, " / " + record.army.pointsLimit + " 分"),
    );
    numbers.append(points, node("span", null, record.army.units.length + " 个单位"));
    open.append(title, numbers);
    open.onclick = () => openRoster(record);
    const actions = node("div", "saved-roster-actions"),
      copy = node("button", null, "复制"),
      remove = node("button", null, "删除");
    copy.setAttribute("aria-label", "复制军表 " + record.name);
    remove.setAttribute("aria-label", "删除军表 " + record.name);
    copy.onclick = () => {
      const duplicate = BuilderLibrary.copy(record, uid, new Date().toISOString());
      try {
        collection = BuilderLibrary.writeDraft(localStorage, duplicate);
        renderSavedRosters();
        setStatus("已复制军表 " + record.name);
      } catch (error) {
        setStatus("复制未保存：" + error.message, true);
      }
    };
    remove.onclick = () => {
      try {
        collection = BuilderLibrary.removeRecord(localStorage, record.id);
        deletedRecord = record;
        showUndo(record.name);
        renderSavedRosters();
      } catch (error) {
        setStatus("删除失败：" + error.message, true);
      }
    };
    actions.append(copy, remove);
    article.append(open, actions);
    (record.status === "draft" ? draftList : list).append(article);
  }
  const empty = message => {
    const box = node("div", "saved-empty");
    box.append(node("h3", null, message));
    return box;
  };
  if (!list.children.length) list.append(empty(
    search ? "没有匹配的军表存档" : "还没有军表存档",
  ));
  if (!draftList.children.length) draftList.append(empty(
    search ? "没有匹配的军表草稿" : "还没有军表草稿",
  ));
}

function showUndo(name) {
  const notice = $("#library-notice");
  notice.hidden = false;
  notice.replaceChildren(node("span", null, "已删除 " + name));
  const undo = node("button", null, "撤销删除");
  undo.onclick = () => {
    if (!deletedRecord) return;
    try {
      collection = deletedRecord.status === "draft"
        ? BuilderLibrary.writeDraft(localStorage, deletedRecord)
        : BuilderLibrary.writeRecord(localStorage, deletedRecord);
      deletedRecord = null;
      notice.hidden = true;
      renderSavedRosters();
    } catch (error) {
      setStatus("恢复失败：" + error.message, true);
    }
  };
  notice.append(undo);
}

function wireLibrary() {
  $("#back-library").onclick = showLibrary;
  $("#saved-search").oninput = renderSavedRosters;
  const settings = BuilderSettings.load();
  document.querySelectorAll('[name="selection-list-style"]').forEach(input => {
    input.checked = input.value === settings.selectionListStyle;
    input.onchange = () => {
      if (!input.checked) return;
      const grid = $("#card-grid"), scrollTop = grid.scrollTop;
      const saved = BuilderSettings.update({selectionListStyle:input.value});
      if (saved.selectionListStyle !== input.value) {
        document.querySelector('[name="selection-list-style"][value="' + saved.selectionListStyle + '"]').checked = true;
        setStatus("设置未能保存到浏览器。", true);
        return;
      }
      cardView.largeExpanded.clear();
      renderBrowser();
      grid.scrollTop = scrollTop;
    };
  });
  $("#open-settings").onclick = () => showDialog($("#settings-dialog"));
  $("#settings-close").onclick = () => $("#settings-dialog").close();
  $("#roster-name").oninput = () => {
    if (!activeRecord) return;
    activeRecord.name = $("#roster-name").value;
    saveActiveRoster();
  };
  $("#roster-name").onchange = () => {
    saveActiveRoster();
    if (activeRecord) $("#roster-name").value = activeRecord.name;
  };
  $("#save-roster").onclick = () => {
    if (!$("#points-limit").reportValidity()) return;
    if (saveActiveRoster({promote:true})) {
      renderSavedRosters();
      setStatus("已保存为正式军表。");
    }
  };
  $(".brand").onclick = (event) => {
    event.preventDefault();
    if (data) showLibrary();
  };
  window.addEventListener("hashchange", navigateLibrary);
  window.addEventListener("beforeunload", (event) => {
    if (
      activeRecord &&
      rosterFingerprint({ ...activeRecord, army }) !== lastSavedRoster &&
      !saveActiveRoster()
    ) {
      event.preventDefault();
      event.returnValue = "";
    }
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden && activeRecord) saveActiveRoster();
  });
  window.addEventListener("pagehide", () => saveActiveRoster());
}
wireEditor();
wireLibrary();
load();
