// src/worker/sync-merge.ts — 同步 blob 的服务端防御性合并（纯函数，无 IO）。

// 服务端 chat blob 防御性合并(并发 PUT 不丢):slot 按 updatedAt max、tombstone 按 deletedAt max,
// 再用时间戳裁决 slot 与同名 tombstone 的生死(slot 比删除新 → 复活并删 tombstone;否则删 slot);convMeta 浅合并。
export function mergeChatBlobsServer(a, b) {
  a = (a && typeof a === "object") ? a : {};
  b = (b && typeof b === "object") ? b : {};
  const aSlots = (a.slots && typeof a.slots === "object") ? a.slots : {};
  const bSlots = (b.slots && typeof b.slots === "object") ? b.slots : {};
  const aMsgs = (a.msgs && typeof a.msgs === "object") ? a.msgs : {};
  const bMsgs = (b.msgs && typeof b.msgs === "object") ? b.msgs : {};
  const aTomb = (a.tombstones && typeof a.tombstones === "object") ? a.tombstones : {};
  const bTomb = (b.tombstones && typeof b.tombstones === "object") ? b.tombstones : {};
  const slots = {}, msgs = {};
  for (const k of new Set([...Object.keys(aSlots), ...Object.keys(bSlots)])) {
    const sa = aSlots[k], sb = bSlots[k];
    const ta = (sa && typeof sa.updatedAt === "number") ? sa.updatedAt : -1;
    const tb = (sb && typeof sb.updatedAt === "number") ? sb.updatedAt : -1;
    if (tb >= ta) { slots[k] = sb || sa; msgs[k] = (k in bMsgs) ? bMsgs[k] : aMsgs[k]; }
    else { slots[k] = sa; msgs[k] = (k in aMsgs) ? aMsgs[k] : bMsgs[k]; }
  }
  const tombstones = {};
  for (const k of new Set([...Object.keys(aTomb), ...Object.keys(bTomb)])) {
    const da = (aTomb[k] && typeof aTomb[k].deletedAt === "number") ? aTomb[k].deletedAt : -1;
    const db = (bTomb[k] && typeof bTomb[k].deletedAt === "number") ? bTomb[k].deletedAt : -1;
    tombstones[k] = db >= da ? bTomb[k] : aTomb[k];
  }
  for (const k of Object.keys(tombstones)) {
    const del = (tombstones[k] && tombstones[k].deletedAt) || 0;
    const upd = (slots[k] && slots[k].updatedAt) || 0;
    if (upd > del) { delete tombstones[k]; }
    else { delete slots[k]; delete msgs[k]; }
  }
  const convMeta = {};
  const am = (a.convMeta && typeof a.convMeta === "object") ? a.convMeta : {};
  const bm = (b.convMeta && typeof b.convMeta === "object") ? b.convMeta : {};
  for (const base of new Set([...Object.keys(am), ...Object.keys(bm)])) {
    convMeta[base] = Object.assign({}, am[base] || {}, bm[base] || {});
  }
  return { slots, msgs, tombstones, convMeta };
}

// 服务端角色卡 blob 防御性合并(并发 PUT 不丢):卡按 meta.updatedAt max、好感度按 updatedAt max、
// tombstone 按 deletedAt max,再用时间戳裁决卡与同名 tombstone 的生死(卡比删除新 → 复活并删 tombstone;否则删卡)。
export function mergeCharsBlobsServer(a, b) {
  a = (a && typeof a === "object") ? a : {};
  b = (b && typeof b === "object") ? b : {};
  const aCards = (a.cards && typeof a.cards === "object") ? a.cards : {};
  const bCards = (b.cards && typeof b.cards === "object") ? b.cards : {};
  const aMeta = (a.meta && typeof a.meta === "object") ? a.meta : {};
  const bMeta = (b.meta && typeof b.meta === "object") ? b.meta : {};
  const aAff = (a.affections && typeof a.affections === "object") ? a.affections : {};
  const bAff = (b.affections && typeof b.affections === "object") ? b.affections : {};
  const aTomb = (a.tombstones && typeof a.tombstones === "object") ? a.tombstones : {};
  const bTomb = (b.tombstones && typeof b.tombstones === "object") ? b.tombstones : {};
  const cards = {}, meta = {};
  for (const k of new Set([...Object.keys(aCards), ...Object.keys(bCards)])) {
    const ma = aMeta[k], mb = bMeta[k];
    const ta = (ma && typeof ma.updatedAt === "number") ? ma.updatedAt : -1;
    const tb = (mb && typeof mb.updatedAt === "number") ? mb.updatedAt : -1;
    if (tb >= ta) { cards[k] = (k in bCards) ? bCards[k] : aCards[k]; meta[k] = mb || ma || { updatedAt: tb }; }
    else { cards[k] = (k in aCards) ? aCards[k] : bCards[k]; meta[k] = ma || mb || { updatedAt: ta }; }
  }
  const affections = {};
  for (const k of new Set([...Object.keys(aAff), ...Object.keys(bAff)])) {
    const ea = aAff[k], eb = bAff[k];
    const ta = (ea && typeof ea.updatedAt === "number") ? ea.updatedAt : -1;
    const tb = (eb && typeof eb.updatedAt === "number") ? eb.updatedAt : -1;
    affections[k] = tb >= ta ? (eb || ea) : (ea || eb);
  }
  const tombstones = {};
  for (const k of new Set([...Object.keys(aTomb), ...Object.keys(bTomb)])) {
    const da = (aTomb[k] && typeof aTomb[k].deletedAt === "number") ? aTomb[k].deletedAt : -1;
    const db = (bTomb[k] && typeof bTomb[k].deletedAt === "number") ? bTomb[k].deletedAt : -1;
    tombstones[k] = db >= da ? bTomb[k] : aTomb[k];
  }
  for (const k of Object.keys(tombstones)) {
    const del = (tombstones[k] && tombstones[k].deletedAt) || 0;
    const upd = (meta[k] && meta[k].updatedAt) || 0;
    if (upd > del) { delete tombstones[k]; }
    else { delete cards[k]; delete meta[k]; delete affections[k]; }
  }
  return { cards, meta, affections, tombstones };
}
