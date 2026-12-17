require('dns').setDefaultResultOrder('ipv4first');
function sanitasiLog(str) {
    if (!str) return '';
    const tok = process.env.TG_TOKEN;
    if (tok) return String(str).split(tok).join('[HIDDEN_TOKEN]');
    return String(str);
}
process.on('uncaughtException', (err) => console.error('[ANTI-CRASH] Uncaught Exception:', sanitasiLog(err.message), sanitasiLog(err.stack)));
process.on('unhandledRejection', (err) => console.error('[ANTI-CRASH] Unhandled Rejection:', sanitasiLog(err && err.stack ? err.stack : err)));

const {
    default: makeWASocket,
    DisconnectReason,
    downloadContentFromMessage,
    initAuthCreds,
    BufferJSON,
    fetchLatestBaileysVersion,
    Browsers
} = require('@whiskeysockets/baileys');
const TelegramBot = require('node-telegram-bot-api');
const express = require('express');
const pino = require('pino');
const NodeCache = require('node-cache');
const { MongoClient } = require('mongodb');
const fs = require('fs');
const os = require('os');
const path = require('path');

// MEMANGGIL MODUL MANDIRI
const { inisialisasiMTProto, uploadBesarMTProto, putuskanMTProto } = require('./mtprotoUploader');
const stealthEngine = require('./stealth');
const schedulerEngine = require('./scheduler');

function isSameContactJid(jidA, jidB) {
    if (!jidA || !jidB) return false;
    if (jidA === jidB) return true;
    const pnA = dbConfig.lidMap[jidA] ? dbConfig.lidMap[jidA] : jidA;
    const pnB = dbConfig.lidMap[jidB] ? dbConfig.lidMap[jidB] : jidB;
    return pnA === pnB;
}

function unwrapMessageContent(msg) {
    let cur = msg;
    for (let i = 0; i < 6; i++) {
        if (!cur) break;
        if (cur.ephemeralMessage && cur.ephemeralMessage.message) {
            cur = cur.ephemeralMessage.message;
        } else if (cur.documentWithCaptionMessage && cur.documentWithCaptionMessage.message) {
            cur = cur.documentWithCaptionMessage.message;
        } else if (cur.viewOnceMessage && cur.viewOnceMessage.message) {
            cur = cur.viewOnceMessage.message;
        } else if (cur.viewOnceMessageV2 && cur.viewOnceMessageV2.message) {
            cur = cur.viewOnceMessageV2.message;
        } else if (cur.viewOnceMessageV2Extension && cur.viewOnceMessageV2Extension.message) {
            cur = cur.viewOnceMessageV2Extension.message;
        } else {
            break;
        }
    }
    return cur;
}

// =========================================================================
// KONFIGURASI LINGKUNGAN
// =========================================================================
const TG_TOKEN = process.env.TG_TOKEN;
const TG_GROUP_ID = process.env.TG_GROUP_ID;
const MONGODB_URI = process.env.MONGODB_URI;
const TG_API_ID = process.env.TG_API_ID;
const TG_API_HASH = process.env.TG_API_HASH;

let envMissing = false;
if (!TG_TOKEN) envMissing = true;
if (!TG_GROUP_ID) envMissing = true;
if (!MONGODB_URI) envMissing = true;

if (envMissing) {
    console.error('[FATAL] Pastikan TG_TOKEN, TG_GROUP_ID, MONGODB_URI sudah diset di Environment Variables.');
    process.exit(1);
}

const HISTORY_SYNC_DELAY_MS = 10 * 1000; 
let ZONA_WAKTU = 'Asia/Jakarta';
if (process.env.TIMEZONE) ZONA_WAKTU = process.env.TIMEZONE; 

function waktuLokal(date = new Date()) {
    return date.toLocaleString('id-ID', { timeZone: ZONA_WAKTU });
}
const HISTORY_BATCH_SIZE = 30;
const BATAS_JALUR_BERAT_BYTES = 15 * 1024 * 1024; 

const tgBot = new TelegramBot(TG_TOKEN, {
    polling: { params: { allowed_updates: JSON.stringify(['message', 'edited_message', 'message_reaction']) } }
});
tgBot.on('polling_error', (err) => console.error('[TG POLLING]', err.message));

const daftarPerintahBot = [
    { command: 'help', description: 'Daftar perintah' },
    { command: 'status', description: 'Cek RAM, antrean & koneksi' },
    { command: 'stealth', description: 'Aktif/nonaktifkan mode stealth (on/off)' },
    { command: 'centangbiru', description: 'Ubah pesan target jadi centang biru' },
    { command: 'setmedia', description: 'Atur batas ukuran media (MB)' },
    { command: 'mystatus', description: 'Laporan viewer status Anda' },
    { command: 'info', description: 'Detail & Status Online Real-time kontak' },
    { command: 'mute', description: 'Bisukan topik ini' },
    { command: 'unmute', description: 'Bunyikan topik ini' },
    { command: 'jadwal', description: 'Jadwalkan pesan WA (cth: /jadwal 10m Halo)' },
    { command: 'listjadwal', description: 'Lihat daftar pesan terjadwal' },
    { command: 'editjadwal', description: 'Edit jadwal (cth: /editjadwal 1 15:00 Teks)' },
    { command: 'bataljadwal', description: 'Batalkan jadwal (cth: /bataljadwal 1)' },
    { command: 'smartcancel', description: 'Atur Smart Cancel on/off (global/personal)' },
    { command: 'online', description: 'Cek status online semua kontak' },
    { command: 'login', description: 'Tautkan/ganti nomor WA' },
    { command: 'restart', description: 'Restart server bot' }
];
async function daftarkanMenuPerintah() {
    try { await tgBot.setMyCommands(daftarPerintahBot); } catch (e) {}
    await delay(600);
    try { await tgBot.setMyCommands(daftarPerintahBot, { scope: { type: 'all_group_chats' } }); } catch (e) {}
    await delay(600);
    try { await tgBot.setMyCommands(daftarPerintahBot, { scope: { type: 'chat', chat_id: TG_GROUP_ID } }); } catch (e) {}
}
setTimeout(daftarkanMenuPerintah, 6000);

// CACHE BERBATAS
const cacheAntiSpam = new NodeCache({ stdTTL: 3600, maxKeys: 2000, checkperiod: 600 });
const cacheAntiDelete = new NodeCache({ stdTTL: 86400, maxKeys: 2000, checkperiod: 600 });
const cacheDedupProtokol = new NodeCache({ stdTTL: 120, maxKeys: 500 });
const cacheEditDariTG = new NodeCache({ stdTTL: 60, maxKeys: 500 });
const statusMemory = new NodeCache({ stdTTL: 86400, maxKeys: 1000 });
const msgMapCache = new NodeCache({ stdTTL: 86400, maxKeys: 2000 });
const cacheTgMsgToWaMemori = new NodeCache({ stdTTL: 3 * 86400, maxKeys: 2000 });
const cacheWaMsgToTg = new NodeCache({ stdTTL: 3 * 86400, maxKeys: 2000 });
const cacheLastMsg = new NodeCache({ stdTTL: 86400, maxKeys: 2000 });
const cacheLastSeen = new NodeCache({ stdTTL: 7 * 86400, maxKeys: 2000 });
const cacheCurrentStatus = new NodeCache({ stdTTL: 2 * 86400, maxKeys: 2000 });
const cacheCallState = new NodeCache({ stdTTL: 3600, maxKeys: 300 });

// KUNCI ANTI-DUPLIKASI PEMBUATAN TOPIK PARALEL
const kunciPembuatanTopik = {};

async function streamKeBuffer(stream) {
    const chunks = [];
    for await (const chunk of stream) chunks.push(chunk);
    return Buffer.concat(chunks);
}

const withTimeout = (promise, ms, name) => {
    let timeoutId;
    const timeoutPromise = new Promise((_, reject) => {
        timeoutId = setTimeout(() => reject(new Error(`Timeout at ${name}`)), ms);
    });
    return Promise.race([promise, timeoutPromise]).finally(() => clearTimeout(timeoutId));
};

let globalSock = null;
let keepAliveInterval = null;
let timerSinkronRiwayat = null;
let bufferRiwayat = [];
let sedangMenungguPairing = false;
let sudahMemintaKode = false;

let dbConfig = {
    topik: {},
    kontak: {},
    sysTopics: {},
    muted: [],
    nomor_wa_utama: null,
    pinned_status_msg_id: null,
    maxMediaMB: 2000,
    topicInfoMsgs: {},
    kataKunci: [], 
    blacklistKataKunci: [], 
    blacklistStatus: [],
    stealthMode: true,
    smartCancelGlobal: true,
    smartCancelPersonal: {},
    lidMap: {} 
};

if (process.env.NOMOR_WA_UTAMA) {
    dbConfig.nomor_wa_utama = process.env.NOMOR_WA_UTAMA;
}

let statusHpSaatIni = 'Menghubungkan...';
let sedangSinkronisasi = false;

// =========================================================================
// ARSITEKTUR MULTI-LANE QUEUE (4 JALUR PEKERJA MANDIRI)
// =========================================================================
const antreanMediaRingan = [];
const antreanMediaBerat = [];
const antreanStatus = [];

let pekerjaRinganAktif = false;
let pekerjaBeratAktif = false;
let pekerjaStatusAktif = false;

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function totalAntreanAktif() {
    return antreanMediaRingan.length + antreanMediaBerat.length + antreanStatus.length;
}

// =========================================================================
// SAFE TELEGRAM SENDER (Anti-Rate Limit & Auto-Fallback Markdown Error)
// =========================================================================
async function safeTG(apiCall, fallbackPlainCall = null) {
    for (let i = 0; i < 3; i++) {
        try {
            return await apiCall();
        } catch (e) {
            let msgErr = '';
            if (e.message) msgErr = e.message;

            if (msgErr.includes('429')) {
                const matched = msgErr.match(/retry after (\d+)/);
                let waitStr = '30';
                if (matched) waitStr = matched[1];
                const wait = parseInt(waitStr, 10);
                console.log(`[TG RATE LIMIT] Menunggu ${wait + 1} detik...`);
                await delay((wait + 1) * 1000);
            } else if (msgErr.includes('message is not modified')) {
                return 'NOT_MODIFIED';
            } else if (msgErr.includes("can't parse entities")) {
                if (fallbackPlainCall) {
                    try { return await fallbackPlainCall(); } catch (e2) { return null; }
                }
                return null;
            } else {
                console.error('[TG ERROR]', msgErr);
                return null;
            }
        }
    }
    return null;
}

function kirimPesanTeksAman(chatId, text, opts = {}) {
    return safeTG(
        () => tgBot.sendMessage(chatId, text, opts),
        () => {
            const plainOpts = { ...opts };
            delete plainOpts.parse_mode;
            return tgBot.sendMessage(chatId, text, plainOpts);
        }
    );
}

function editPesanTeksAman(text, opts = {}) {
    return safeTG(
        () => tgBot.editMessageText(text, opts),
        () => {
            const plainOpts = { ...opts };
            delete plainOpts.parse_mode;
            return tgBot.editMessageText(text, plainOpts);
        }
    );
}

function parseVCard(vcardText) {
    if (!vcardText) return null;
    const namaMatch = vcardText.match(/FN:(.+)/);
    let nama = null;
    if (namaMatch) nama = namaMatch[1].trim();
    
    const nomorList = [...vcardText.matchAll(/TEL[^:]*:([+()\d\s-]+)/g)].map((m) => m[1].replace(/[^\d]/g, '')).filter((x) => {
        let ok = true;
        if (!x) ok = false;
        return ok;
    });
    
    let noData = false;
    if (!nama) {
        if (nomorList.length === 0) noData = true;
    }
    if (noData) return null;
    return { nama: nama, nomorList: nomorList };
}

async function setTGReaksi(msgId, emoji) {
    try {
        await fetch(`https://api.telegram.org/bot${TG_TOKEN}/setMessageReaction`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ chat_id: TG_GROUP_ID, message_id: msgId, reaction: [{ type: 'emoji', emoji }] })
        });
    } catch (e) {
        console.error('[TG REACTION ERROR]', e.message);
    }
}

function isErrorTopikBasi(pesanError) {
    if (!pesanError) return false;
    if (pesanError.includes('thread not found')) return true;
    if (pesanError.includes('TOPIC_ID_INVALID')) return true;
    if (pesanError.includes('message thread not found')) return true;
    return false;
}

async function kirimKeTopik({ jid, sysKey }, kirimFn) {
    let threadId = null;
    if (sysKey) threadId = dbConfig.sysTopics[sysKey];
    else threadId = dbConfig.topik[jid];

    try {
        return await kirimFn(threadId);
    } catch (e) {
        let errMsg = '';
        if (e.message) errMsg = e.message;

        if (!isErrorTopikBasi(errMsg)) {
            console.error('[TG ERROR]', errMsg);
            return null;
        }
        let identitas = jid;
        if (sysKey) identitas = sysKey;
        console.log(`[TOPIK STALE] Thread ${threadId} tidak valid lagi (${identitas}), membuat ulang...`);

        try {
            if (sysKey) {
                delete dbConfig.sysTopics[sysKey];
                await simpanKonfigurasiDB();
                await inisialisasiTopikSistem();
            } else {
                delete dbConfig.topik[jid];
                delete dbConfig.topicInfoMsgs[jid];
                await simpanKonfigurasiDB();
                await pastikanTopik(jid);
            }
        } catch (e2) {
            console.error('[TOPIK RECREATE GAGAL]', e2.message);
            return null;
        }

        if (sysKey) threadId = dbConfig.sysTopics[sysKey];
        else threadId = dbConfig.topik[jid];

        if (!threadId) return null;

        try {
            return await kirimFn(threadId);
        } catch (e3) {
            console.error('[TOPIK RETRY GAGAL]', e3.message);
            return null;
        }
    }
}

// =========================================================================
// MONGODB & PERSISTENT TASK QUEUE (ANTI-PESAN HILANG SAAT RESTART)
// =========================================================================
const mongoClient = new MongoClient(MONGODB_URI, { serverSelectionTimeoutMS: 15000 });
let authCollection, configCollection, replyMapCollection, pendingTasksCollection;

async function hubungkanDatabase() {
    await mongoClient.connect();
    const db = mongoClient.db('wa_backup_db');
    authCollection = db.collection('auth_sessions');
    configCollection = db.collection('bot_config');
    replyMapCollection = db.collection('reply_map');
    pendingTasksCollection = db.collection('pending_tasks');
    console.log('[DB] Terhubung ke MongoDB Atlas.');

    await replyMapCollection.createIndex({ createdAt: 1 }, { expireAfterSeconds: 3 * 86400 }).catch(() => {});
    await pendingTasksCollection.createIndex({ createdAt: 1 }, { expireAfterSeconds: 2 * 86400 }).catch(() => {});

    const config = await configCollection.findOne({ _id: 'global_settings' });
    if (config) {
        dbConfig = { ...dbConfig, ...config };
        if (!dbConfig.lidMap) dbConfig.lidMap = {};
        if (dbConfig.smartCancelGlobal === undefined) dbConfig.smartCancelGlobal = true;
        if (!dbConfig.smartCancelPersonal) dbConfig.smartCancelPersonal = {};
        delete dbConfig._id;
    }
    await inisialisasiTopikSistem();
    await inisialisasiMTProto(configCollection, TG_API_ID, TG_API_HASH, TG_TOKEN);
    await schedulerEngine.inisialisasiScheduler(db, {
        getSock: () => globalSock,
        dbConfig,
        getZonaWaktu: () => ZONA_WAKTU,
        TG_GROUP_ID,
        stealthEngine,
        simpanPemetaanSent,
        simpanPemetaanReply,
        ambilPemetaanReply,
        ambilInfoKontak,
        kirimPesanTeksAman,
        simpanKonfigurasiDB
    });
}

let timerSimpanConfig = null;
async function simpanKonfigurasiDB() {
    if (timerSimpanConfig) clearTimeout(timerSimpanConfig);
    timerSimpanConfig = setTimeout(async () => {
        try {
            if (configCollection) {
                await configCollection.updateOne({ _id: 'global_settings' }, { $set: dbConfig }, { upsert: true });
            }
        } catch (e) {
            console.error('[DB SAVE ERROR]', e.message);
        }
    }, 2500);
}

async function simpanPemetaanReply(tgMsgId, data) {
    cacheTgMsgToWaMemori.set(tgMsgId, data);
    if (!replyMapCollection) return;
    try {
        const serialized = JSON.parse(JSON.stringify(data, BufferJSON.replacer));
        await replyMapCollection.updateOne(
            { _id: tgMsgId },
            { $set: { payload: serialized, waJid: data.waJid, createdAt: new Date() } },
            { upsert: true }
        );
    } catch (e) {}
}

async function ambilPemetaanReply(tgMsgId) {
    const dariMemori = cacheTgMsgToWaMemori.get(tgMsgId);
    if (dariMemori) return dariMemori;
    if (!replyMapCollection) return null;
    try {
        const doc = await replyMapCollection.findOne({ _id: tgMsgId });
        if (!doc) return null;
        let data = null;
        if (doc.payload) {
            data = JSON.parse(JSON.stringify(doc.payload), BufferJSON.reviver);
        } else {
            data = { waJid: doc.waJid, waMsg: doc.waMsg };
        }
        cacheTgMsgToWaMemori.set(tgMsgId, data); 
        return data;
    } catch (e) {
        return null;
    }
}

async function simpanPemetaanSent(waMsgId, tgMsgId, threadId, meta = {}) {
    if (!waMsgId || !tgMsgId) return;
    const data = {
        tgMsgId,
        threadId,
        isMedia: !!meta.isMedia,
        prefixHeader: meta.prefixHeader || ''
    };
    msgMapCache.set(waMsgId, data);
    cacheWaMsgToTg.set(waMsgId, tgMsgId);
    if (!replyMapCollection) return;
    try {
        await replyMapCollection.updateOne(
            { _id: 'wa_' + waMsgId },
            { $set: { ...data, createdAt: new Date() } },
            { upsert: true }
        );
    } catch (e) {}
}

async function ambilPemetaanSent(waMsgId) {
    if (!waMsgId) return null;
    const dariMemori = msgMapCache.get(waMsgId);
    if (dariMemori) return dariMemori;
    if (!replyMapCollection) return null;
    try {
        const doc = await replyMapCollection.findOne({ _id: 'wa_' + waMsgId });
        if (!doc) return null;
        const data = {
            tgMsgId: doc.tgMsgId,
            threadId: doc.threadId,
            isMedia: !!doc.isMedia,
            prefixHeader: doc.prefixHeader || ''
        };
        msgMapCache.set(waMsgId, data);
        cacheWaMsgToTg.set(waMsgId, doc.tgMsgId);
        return data;
    } catch (e) {
        return null;
    }
}

async function catatTugasKeDB(taskObj) {
    if (!pendingTasksCollection) return;
    try {
        const serialized = JSON.parse(JSON.stringify(taskObj, BufferJSON.replacer));
        await pendingTasksCollection.updateOne(
            { _id: taskObj.idPesan },
            { $set: { data: serialized, createdAt: new Date() } },
            { upsert: true }
        );
    } catch (e) {
        console.error('[DB TASK SAVE ERROR]', e.message);
    }
}

async function hapusTugasDariDB(idPesan) {
    if (!pendingTasksCollection) return;
    try {
        await pendingTasksCollection.deleteOne({ _id: idPesan });
    } catch (e) {}
}

async function pulihkanTugasTertunda() {
    if (!pendingTasksCollection) return;
    try {
        const docs = await pendingTasksCollection.find({}).sort({ createdAt: 1 }).toArray();
        if (docs.length === 0) return;

        console.log(`[RECOVERY] Memulihkan ${docs.length} tugas media yang tertunda dari MongoDB...`);
        for (const doc of docs) {
            try {
                const taskObj = JSON.parse(JSON.stringify(doc.data), BufferJSON.reviver);
                if (taskObj.jalur === 'berat') {
                    antreanMediaBerat.push(taskObj);
                } else {
                    antreanMediaRingan.push(taskObj);
                }
            } catch (errParse) {
                await hapusTugasDariDB(doc._id);
            }
        }
        pemicuPekerjaMediaRingan();
        pemicuPekerjaMediaBerat();
    } catch (e) {
        console.error('[RECOVERY ERROR]', e.message);
    }
}

const cacheAuthKeys = new NodeCache({ stdTTL: 3600, maxKeys: 3000, checkperiod: 600, useClones: false });

async function useMongoDBAuthState() {
    let creds;
    const doc = await authCollection.findOne({ _id: 'creds' });
    if (doc) creds = JSON.parse(JSON.stringify(doc.data), BufferJSON.reviver);
    else creds = initAuthCreds();

    return {
        state: {
            creds,
            keys: {
                get: async (type, ids) => {
                    const data = {};
                    const missingIds = [];
                    for (const id of ids) {
                        const cacheKey = `${type}-${id}`;
                        const cached = cacheAuthKeys.get(cacheKey);
                        if (cached !== undefined) {
                            if (cached !== null) data[id] = cached;
                        } else {
                            missingIds.push(id);
                        }
                    }
                    if (missingIds.length > 0) {
                        const dbKeys = missingIds.map((id) => `${type}-${id}`);
                        const recs = await authCollection.find({ _id: { $in: dbKeys } }).toArray();
                        const foundMap = {};
                        for (const rec of recs) {
                            const val = JSON.parse(JSON.stringify(rec.data), BufferJSON.reviver);
                            foundMap[rec._id] = val;
                            cacheAuthKeys.set(rec._id, val);
                        }
                        for (const id of missingIds) {
                            const k = `${type}-${id}`;
                            if (foundMap[k]) data[id] = foundMap[k];
                            else cacheAuthKeys.set(k, null);
                        }
                    }
                    return data;
                },
                set: async (data) => {
                    const ops = [];
                    for (const category in data) {
                        for (const id in data[category]) {
                            const value = data[category][id];
                            const _id = `${category}-${id}`;
                            if (value) {
                                cacheAuthKeys.set(_id, value);
                                ops.push({
                                    updateOne: {
                                        filter: { _id },
                                        update: { $set: { data: JSON.parse(JSON.stringify(value, BufferJSON.replacer)) } },
                                        upsert: true
                                    }
                                });
                            } else {
                                cacheAuthKeys.set(_id, null);
                                ops.push({ deleteOne: { filter: { _id } } });
                            }
                        }
                    }
                    if (ops.length > 0) {
                        await authCollection.bulkWrite(ops, { ordered: false });
                    }
                }
            }
        },
        saveCreds: async () => {
            await authCollection.updateOne({ _id: 'creds' }, { $set: { data: JSON.parse(JSON.stringify(creds, BufferJSON.replacer)) } }, { upsert: true });
        }
    };
}

// =========================================================================
// INFO KONTAK & MAPPING LID
// =========================================================================
function ambilInfoKontak(jid, pushNameFallback) {
    if (!jid) return { nama: 'Unknown', nomor: 'Unknown', isLid: false, isGrup: false };
    
    let isLid = false;
    if (jid.includes('@lid')) isLid = true;
    
    let isGrup = false;
    if (jid.endsWith('@g.us')) isGrup = true;

    let targetPnJid = jid;
    if (isLid) {
        if (dbConfig.lidMap[jid]) {
            targetPnJid = dbConfig.lidMap[jid];
        }
    }

    const nomorAsli = targetPnJid.split('@')[0];
    
    let nama = dbConfig.kontak[targetPnJid];
    if (!nama) nama = dbConfig.kontak[jid];
    if (!nama) nama = pushNameFallback;

    if (!nama) {
        if (isGrup) {
            nama = 'Grup ' + nomorAsli;
        } else if (isLid) {
            if (targetPnJid === jid) {
                nama = 'Kontak Pribadi (LID)';
            } else {
                nama = '+' + nomorAsli;
            }
        } else {
            nama = '+' + nomorAsli;
        }
    } else {
        dbConfig.kontak[targetPnJid] = nama;
        if (isLid) dbConfig.kontak[jid] = nama;
    }

    let isRahasia = false;
    if (targetPnJid === jid) {
        if (isLid) isRahasia = true;
    }

    let num = nomorAsli;
    if (isRahasia) num = 'Disembunyikan (LID)';

    return { 
        nama: nama, 
        nomor: num, 
        isLid: isLid, 
        isGrup: isGrup,
        pnJid: targetPnJid
    };
}

async function prosesProtokolPesan(protoMsg, jidPelaku, fallbackRemoteJid = null) {
    if (!protoMsg || !protoMsg.key || !protoMsg.key.id) return;

    const idTarget = protoMsg.key.id;
    let jidChat = protoMsg.key.remoteJid || fallbackRemoteJid;
    if (!jidChat) return;

    // Resolusi topik lintas LID <-> PN
    if (!dbConfig.topik[jidChat]) {
        if (dbConfig.lidMap[jidChat] && dbConfig.topik[dbConfig.lidMap[jidChat]]) {
            jidChat = dbConfig.lidMap[jidChat];
        } else {
            for (const [lidK, pnV] of Object.entries(dbConfig.lidMap)) {
                if (pnV === jidChat && dbConfig.topik[lidK]) {
                    jidChat = lidK;
                    break;
                }
            }
        }
    }

    const isHapus = (protoMsg.type === 0 || protoMsg.type === 'REVOKE');
    const isEdit = (protoMsg.type === 14 || protoMsg.type === 'MESSAGE_EDIT');
    if (!isHapus && !isEdit) return;

    // Ekstrak teks baru jika event adalah edit
    let teksBaru = null;
    if (isEdit) {
        const editedContent = unwrapMessageContent(protoMsg.editedMessage);
        if (editedContent) {
            teksBaru = editedContent.conversation
                || editedContent.extendedTextMessage?.text
                || editedContent.imageMessage?.caption
                || editedContent.videoMessage?.caption
                || editedContent.documentMessage?.caption
                || null;
        }
        if (!teksBaru) teksBaru = '(media/tidak terbaca)';

        // Cegah echo/loop jika edit ini baru saja dikirim dari Telegram
        if (cacheEditDariTG.get(idTarget) === teksBaru) {
            console.log('[EDIT ECHO SKIP] Abaikan pantulan edit dari Telegram:', idTarget);
            return;
        }
    }

    // Dedup key menyertakan teksBaru untuk edit agar edit berurutan tidak terblokir
    const dedupKey = isHapus ? ('hapus-' + idTarget) : ('edit-' + idTarget + '-' + teksBaru);
    if (cacheDedupProtokol.has(dedupKey)) return;
    cacheDedupProtokol.set(dedupKey, true);

    if (!dbConfig.topik[jidChat]) return;

    const dataAsli = cacheAntiDelete.get(idTarget);
    let namaPengirim = (dataAsli && dataAsli.pengirim)
        ? dataAsli.pengirim
        : (jidPelaku ? ambilInfoKontak(jidPelaku, null).nama : ambilInfoKontak(jidChat, null).nama);

    const mapSent = await ambilPemetaanSent(idTarget);
    let tgMsgIdAsli = mapSent ? mapSent.tgMsgId : cacheWaMsgToTg.get(idTarget);
    const threadIdChat = dbConfig.topik[jidChat];
    const groupIdBersih = TG_GROUP_ID.toString().replace('-100', '');

    let linkAsli = '';
    if (tgMsgIdAsli && threadIdChat) {
        linkAsli = `\n🔗 [Lihat pesan asli](https://t.me/c/${groupIdBersih}/${threadIdChat}/${tgMsgIdAsli})`;
    }

    let note = '';
    if (isHapus) {
        const isiHapus = (dataAsli && dataAsli.teks) ? dataAsli.teks : '(media, isi tidak tercatat)';
        note = `🗑️ *Pesan Dihapus*\n👤 Dari: ${namaPengirim}\n💬 Isi pesan: "${isiHapus}"${linkAsli}`;
    } else {
        const isiLama = (dataAsli && dataAsli.teks) ? dataAsli.teks : '(tidak tercatat)';
        note = `✏️ *Pesan Diedit*\n👤 Dari: ${namaPengirim}\n📝 Sebelum: "${isiLama}"\n📝 Sesudah: "${teksBaru}"${linkAsli}`;

        // SINKRONISASI LANGSUNG: Edit pesan asli di Telegram jika pemetaan ditemukan
        if (tgMsgIdAsli && teksBaru !== '(media/tidak terbaca)') {
            const prefix = (mapSent && mapSent.prefixHeader) ? mapSent.prefixHeader : '';
            const kontenTgBaru = `${prefix}💬 ${teksBaru}\n_(✏️ diedit)_`;
            try {
                if (mapSent && mapSent.isMedia) {
                    await safeTG(
                        () => tgBot.editMessageCaption(`${prefix}${teksBaru}\n_(✏️ diedit)_`, { chat_id: TG_GROUP_ID, message_id: tgMsgIdAsli, parse_mode: 'Markdown' }),
                        () => tgBot.editMessageCaption(`${prefix}${teksBaru}\n(diedit)`, { chat_id: TG_GROUP_ID, message_id: tgMsgIdAsli })
                    );
                } else {
                    await editPesanTeksAman(kontenTgBaru, { chat_id: TG_GROUP_ID, message_id: tgMsgIdAsli, parse_mode: 'Markdown' });
                }
            } catch (errEditTg) {
                console.error('[SYNC EDIT WA->TG ERROR]', errEditTg.message);
            }
        }

        if (dataAsli) cacheAntiDelete.set(idTarget, { ...dataAsli, teks: teksBaru });
    }

    await kirimKeTopik({ jid: jidChat }, (tId) => kirimPesanTeksAman(TG_GROUP_ID, note, { message_thread_id: tId, parse_mode: 'Markdown' }));
    await kirimKeTopik({ sysKey: 'audit' }, (tId) => kirimPesanTeksAman(TG_GROUP_ID, note, { message_thread_id: tId, parse_mode: 'Markdown' }));
}

// =========================================================================
// TOPIK TELEGRAM (Dilengkapi Mutex Lock Anti-Duplikat Saat Paralel)
// =========================================================================
async function inisialisasiTopikSistem() {
    const sysNames = {
        audit: '🗑️ Audit Log',
        aktivitas: '📝 Log Aktivitas',
        statusWA: '📱 Status WA',
        perintah: '📌 Perintah Bot',
        kataKunci: '🔔 Kata Kunci'
    };
    let updated = false;
    for (const [key, name] of Object.entries(sysNames)) {
        if (!dbConfig.sysTopics[key]) {
            const t = await safeTG(() => tgBot.createForumTopic(TG_GROUP_ID, name));
            if (t) { dbConfig.sysTopics[key] = t.message_thread_id; updated = true; await delay(1500); }
        }
    }
    if (updated) await simpanKonfigurasiDB();
}

async function pastikanTopik(jid, pushName) {
    if (dbConfig.topik[jid]) return dbConfig.topik[jid];
    if (jid.includes('@lid')) {
        const pn = dbConfig.lidMap[jid];
        if (pn) {
            if (dbConfig.topik[pn]) {
                dbConfig.topik[jid] = dbConfig.topik[pn];
                return dbConfig.topik[pn];
            }
        }
    } else if (jid.endsWith('@s.whatsapp.net')) {
        for (const [lidKey, pnVal] of Object.entries(dbConfig.lidMap)) {
            if (pnVal === jid) {
                if (dbConfig.topik[lidKey]) {
                    dbConfig.topik[jid] = dbConfig.topik[lidKey];
                    return dbConfig.topik[lidKey];
                }
            }
        }
    }

    if (kunciPembuatanTopik[jid]) {
        return await kunciPembuatanTopik[jid];
    }

    kunciPembuatanTopik[jid] = (async () => {
        try {
            if (dbConfig.topik[jid]) return dbConfig.topik[jid];

            let isGrup = false;
            if (jid.endsWith('@g.us')) isGrup = true;
            
            if (isGrup) {
                if (globalSock) {
                    try {
                        const meta = await Promise.race([
                            globalSock.groupMetadata(jid),
                            new Promise((_, reject) => setTimeout(() => reject(new Error('Timeout Get Metadata')), 5000))
                        ]);

                        if (meta) {
                            if (meta.subject) dbConfig.kontak[jid] = meta.subject;
                            if (meta.participants) {
                                let changed = false;
                                for (const p of meta.participants) {
                                    if (p.lid) {
                                        if (p.id) {
                                            if (!dbConfig.lidMap[p.lid]) {
                                                dbConfig.lidMap[p.lid] = p.id;
                                                changed = true;
                                                if (dbConfig.topik[p.lid]) {
                                                    let namaTujuan = dbConfig.kontak[p.lid];
                                                    if (!namaTujuan) namaTujuan = dbConfig.kontak[p.id];
                                                    if (!namaTujuan) namaTujuan = p.id.split('@')[0];
                                                    await renameTopikJikaPerlu(p.lid, namaTujuan, false);
                                                }
                                            }
                                        }
                                    }
                                }
                                if (changed) await simpanKonfigurasiDB();
                            }
                        }
                    } catch (e) {}
                }
            }

            const info = ambilInfoKontak(jid, pushName);
            let namaFolder = info.nama;
            if (info.isGrup) namaFolder = '👥 GRUP: ' + info.nama;
            else namaFolder = '👤 ' + info.nama;

            if (info.nomor !== 'Disembunyikan (LID)') {
                if (!info.isGrup) {
                    namaFolder += ' (' + info.nomor + ')';
                }
            }
            namaFolder = namaFolder.substring(0, 127);

            const result = await safeTG(() => tgBot.createForumTopic(TG_GROUP_ID, namaFolder));
            if (!result) return null;

            dbConfig.topik[jid] = result.message_thread_id;

            if (!info.isGrup) {
                let displayNum = `+${info.nomor}`;
                if (info.nomor === 'Disembunyikan (LID)') displayNum = 'Nomor Disembunyikan (LID)';
                
                const infoMsg = await kirimPesanTeksAman(TG_GROUP_ID,
                    `ℹ️ *INFO KONTAK*\nNama: ${info.nama}\nNomor: ${displayNum}\nStatus: 🔴 Offline`,
                    { message_thread_id: result.message_thread_id, parse_mode: 'Markdown' });
                if (infoMsg) {
                    dbConfig.topicInfoMsgs[jid] = infoMsg.message_id;
                    await safeTG(() => tgBot.pinChatMessage(TG_GROUP_ID, infoMsg.message_id, { disable_notification: true }));
                }
            }

            await simpanKonfigurasiDB();
            return dbConfig.topik[jid];
        } finally {
            delete kunciPembuatanTopik[jid];
        }
    })();

    return await kunciPembuatanTopik[jid];
}

async function renameTopikJikaPerlu(jid, namaBaru, isGrup) {
    if (!namaBaru) return;
    dbConfig.kontak[jid] = namaBaru;
    await simpanKonfigurasiDB();

    const threadId = dbConfig.topik[jid];
    if (!threadId) return;

    let namaTopikBaru = namaBaru;
    if (isGrup) namaTopikBaru = '👥 GRUP: ' + namaBaru;
    else namaTopikBaru = '👤 ' + namaBaru;

    const info = ambilInfoKontak(jid, null);
    if (info.nomor !== 'Disembunyikan (LID)') {
        if (!isGrup) {
            namaTopikBaru += ' (' + info.nomor + ')';
        }
    }

    try {
        await tgBot.editForumTopic(TG_GROUP_ID, threadId, { name: namaTopikBaru.substring(0, 127) });
    } catch (e) {}
}

// =========================================================================
// STATUS COMMAND CENTER
// =========================================================================
let lastPinnedText = '';
async function perbaruiStatusTelegram(statusBaru, paksa = false) {
    let diamSaja = false;
    if (!paksa) {
        if (statusHpSaatIni === statusBaru) {
            if (dbConfig.pinned_status_msg_id) {
                if (totalAntreanAktif() === 0) {
                    if (!sedangSinkronisasi) {
                        diamSaja = true;
                    }
                }
            }
        }
    }
    if (diamSaja) return;

    statusHpSaatIni = statusBaru;

    let statusStealth = '🔴 NONAKTIF';
    if (dbConfig.stealthMode) statusStealth = '🟢 AKTIF (Hantu)';

    let teksStatus = `🖥️ *COMMAND CENTER*\n\n📱 Koneksi WA: *${statusBaru}*\n🕶️ Mode Stealth: *${statusStealth}*\n📁 Batas Media: ${dbConfig.maxMediaMB} MB\n📦 Antrean: ${antreanMediaRingan.length} ringan | ${antreanMediaBerat.length} berat | ${antreanStatus.length} story`;
    if (sedangSinkronisasi) teksStatus += `\n⏳ Sinkronisasi riwayat berjalan...`;

    if (dbConfig.pinned_status_msg_id) {
        if (teksStatus === lastPinnedText) return;
    }

    try {
        if (dbConfig.pinned_status_msg_id) {
            const editRes = await editPesanTeksAman(teksStatus, { chat_id: TG_GROUP_ID, message_id: dbConfig.pinned_status_msg_id, parse_mode: 'Markdown' });
            if (editRes) lastPinnedText = teksStatus;
            if (!editRes) {
                dbConfig.pinned_status_msg_id = null; 
                await simpanKonfigurasiDB();
            }
        } 
        
        if (!dbConfig.pinned_status_msg_id) {
            const msg = await kirimPesanTeksAman(TG_GROUP_ID, teksStatus, { parse_mode: 'Markdown' });
            if (msg) {
                dbConfig.pinned_status_msg_id = msg.message_id;
                await simpanKonfigurasiDB();
                await safeTG(() => tgBot.pinChatMessage(TG_GROUP_ID, msg.message_id, { disable_notification: true }));
            }
        }
    } catch (e) {
        dbConfig.pinned_status_msg_id = null;
    }
}

// =========================================================================
// COMMAND TELEGRAM
// =========================================================================
const DURASI_AUTO_HAPUS_PERINTAH = 5 * 60 * 1000;

tgBot.on('message', async (msg) => {
    if (msg.chat.id.toString() !== TG_GROUP_ID) return;
    if (msg.from && msg.from.is_bot && msg.from.username !== 'GroupAnonymousBot') return;

    const threadId = msg.message_thread_id;
    let targetJid = undefined;
    for (const key of Object.keys(dbConfig.topik)) {
        if (dbConfig.topik[key] === threadId) {
            if (!targetJid || key.endsWith('@s.whatsapp.net')) {
                targetJid = key;
            }
        }
    }

    let teks = msg.text;
    if (!teks) teks = msg.caption;
    if (!teks) teks = '';
    
    const args = teks.split(' ');
    let cmd = args[0].split('@')[0];
    cmd = cmd.toLowerCase();
    if (cmd.startsWith('/')) console.log('[CMD DITERIMA]', cmd, '| from:', msg.from ? msg.from.username : 'unknown');

    const userMsgId = msg.message_id;
    const jadwalkanHapusPerintah = (idBalasan) => {
        if (!cmd.startsWith('/')) return; 
        setTimeout(async () => {
            try { await tgBot.deleteMessage(TG_GROUP_ID, userMsgId); } catch (e) {}
            if (idBalasan) { try { await tgBot.deleteMessage(TG_GROUP_ID, idBalasan); } catch (e) {} }
        }, DURASI_AUTO_HAPUS_PERINTAH);
    };
    
    const balasPerintah = async (teksBalasan, opts = {}) => {
        const hasil = await kirimPesanTeksAman(TG_GROUP_ID, teksBalasan, { message_thread_id: threadId, ...opts });
        let msgIdBalsan = null;
        if (hasil) {
            if (hasil.message_id) msgIdBalsan = hasil.message_id;
        }
        jadwalkanHapusPerintah(msgIdBalsan);
        return hasil;
    };

    if (cmd === '/help') {
        const help = `🛠️ *MENU COMMAND*\n\n*Penjadwalan Pesan*:\n/jadwal [waktu] [pesan] - Jadwalkan pesan (cth: 10m, 14:30, 25/12/2026, tiap tgl 25, tiap bulan, tiap tahun 17/08)\n/listjadwal - Lihat daftar pesan terjadwal\n/editjadwal [no] [waktu] [pesan] - Edit jadwal\n/bataljadwal [no/semua] - Batalkan jadwal\n/smartcancel [on/off/reset] - Atur auto-batal jadwal (personal/global)\n\n*Umum* (di 📌 Perintah Bot):\n/status - Diagnostik server & antrean\n/stealth [on/off] - Mode hantu\n/centangbiru - Ubah pesan target jadi centang biru\n/setmedia [MB] - Set batas media\n/mystatus - Laporan viewer status Anda\n/online - Status online semua kontak\n/restart - Restart bot\n/login [nomor] - Tautkan nomor WA\n\n*Kata Kunci*:\n/addkata, /listkata, /delkata, /blacklistkata, /unblacklistkata\n\n*Status WA*:\n/nostatus, /yesstatus\n\n*Topik Kontak*:\n/info - Detail & Status Online Real-time kontak\n/mute, /unmute, /hapustopik\n\n*Lainnya*:\n/hapussemuatopik konfirmasi - Hapus semua topik\n\n💬 Ketik langsung di topik untuk kirim pesan. Reply pesan untuk membalas spesifik, atau Edit pesan Telegram untuk mengedit pesan di WA.`;
        return balasPerintah(help, { parse_mode: 'Markdown' });
    }

    if (cmd === '/jadwal' || cmd === '/listjadwal' || cmd === '/editjadwal' || cmd === '/bataljadwal' || cmd === '/smartcancel') {
        await schedulerEngine.tanganiPerintah(cmd, teks, msg, targetJid, threadId, balasPerintah);
        return;
    }

    if (cmd === '/mystatus') {
        const keys = statusMemory.keys();
        let myStatuses = [];
        for (const k of keys) {
            const stat = statusMemory.get(k);
            if (stat) {
                if (stat.isMyOwn) myStatuses.push(stat);
            }
        }
        if (myStatuses.length === 0) return balasPerintah(`⚠️ Belum ada status Anda yang tersimpan di memori (24 jam terakhir).`);
        
        let replyText = `📱 *LAPORAN STATUS ANDA*\n\n`;
        myStatuses.forEach((stat, i) => {
            let teksPendek = '[Media]';
            if (stat.teks) {
                if (stat.teks.length > 35) {
                    teksPendek = stat.teks.substring(0, 35) + '...';
                } else {
                    teksPendek = stat.teks;
                }
            }
            
            let jmlAudience = '?';
            if (stat.audience) {
                if (stat.audience.length) jmlAudience = stat.audience.length;
            }

            replyText += `*${i+1}.* _${teksPendek}_\n👥 Izin: ${jmlAudience} kontak | 👀 Viewer: ${stat.viewers.length}\n\n`;
        });
        return balasPerintah(replyText, { parse_mode: 'Markdown' });
    }

    if (cmd === '/centangbiru') {
        if (!targetJid) return balasPerintah(`⚠️ Gunakan di dalam topik kontak.`);
        if (!globalSock) return balasPerintah(`⚠️ Socket terputus.`);
        try {
            await stealthEngine.paksaCentangBiru(globalSock, targetJid, cacheLastMsg);
            return balasPerintah(`✅ Status pesan terakhir telah diubah menjadi *Centang Biru (Dibaca)*.`, { parse_mode: 'Markdown' });
        } catch (e) {
            return balasPerintah(`❌ Gagal: ${e.message}`);
        }
    }

    if (cmd === '/stealth') {
        let arg = '';
        if (args[1]) arg = args[1];
        arg = arg.toLowerCase();
        
        if (arg === 'on') {
            dbConfig.stealthMode = true;
            await stealthEngine.tembakOfflineJIT(globalSock, dbConfig);
            stealthEngine.jalankanBeaconJittering(globalSock, dbConfig);
        } else if (arg === 'off') {
            dbConfig.stealthMode = false;
            stealthEngine.hentikanBeaconJittering();
        } else {
            return balasPerintah(`⚠️ Format: \`/stealth on\` / \`/stealth off\``, { parse_mode: 'Markdown' });
        }
        await simpanKonfigurasiDB();
        perbaruiStatusTelegram(statusHpSaatIni, true);
        
        let tSt = 'NONAKTIF';
        if (dbConfig.stealthMode) tSt = 'AKTIF';
        return balasPerintah(`✅ Mode Stealth: *${tSt}*`, { parse_mode: 'Markdown' });
    }

    if (cmd === '/setmedia') {
        const mb = parseInt(args[1], 10);
        if (isNaN(mb)) return balasPerintah(`⚠️ Ketik: \`/setmedia 100\``, { parse_mode: 'Markdown' });
        if (mb <= 0) return balasPerintah(`⚠️ Ketik: \`/setmedia 100\``, { parse_mode: 'Markdown' });

        dbConfig.maxMediaMB = mb;
        await simpanKonfigurasiDB();
        perbaruiStatusTelegram(statusHpSaatIni, true);
        return balasPerintah(`✅ Batas media diperbarui: *${mb} MB*`, { parse_mode: 'Markdown' });
    }

    // COMMAND INFO DENGAN REAL-TIME STATUS
    if (cmd === '/info') {
        if (!targetJid) return balasPerintah(`⚠️ Jalankan di dalam topik kontak.`);
        const info = ambilInfoKontak(targetJid, null);
        let ketLid = '';
        if (info.nomor === 'Disembunyikan (LID)') ketLid = '\n_(Komunitas/Saluran WA)_';
        
        let idTampil = info.pnJid;
        if (!idTampil) idTampil = targetJid;

        if (!info.isGrup) {
            if (globalSock) {
                try {
                    await globalSock.presenceSubscribe(idTampil);
                    await delay(1200); 
                } catch (e) {}
            }
        }
        
        let statusOnline = cacheCurrentStatus.get(idTampil);
        if (!statusOnline) statusOnline = cacheCurrentStatus.get(targetJid);
        if (!statusOnline) statusOnline = '🔴 Offline / Diprivasi';
        
        let terakhirTerlihat = '';
        if (statusOnline.includes('Offline')) {
            let lsWaktu = cacheLastSeen.get(idTampil);
            if (!lsWaktu) lsWaktu = cacheLastSeen.get(targetJid);
            
            if (lsWaktu) {
                terakhirTerlihat = `\n🕒 Terakhir terlihat: ${waktuLokal(new Date(lsWaktu))}`;
            } else {
                terakhirTerlihat = `\n🕒 Terakhir terlihat: _(Tidak tersedia / Diprivasi)_`;
            }
        }

        let bio = '';
        if (!info.isGrup) {
            if (globalSock) {
                try {
                    const st = await globalSock.fetchStatus(idTampil);
                    if (st) {
                        if (st.status) bio = `\n📝 Bio: ${st.status}`;
                    }
                } catch (e) { }
            }
        }
        
        let displayNomor = 'LID';
        if (info.nomor !== 'Disembunyikan (LID)') displayNomor = '+' + info.nomor;

        const teksInfo = `ℹ️ *DETAIL KONTAK*\n\n👤 Nama: ${info.nama}\n📞 Nomor: \`${displayNomor}\`\n💬 Tipe: ${info.isGrup ? 'Grup' : 'Pribadi'}\n📶 Status: ${statusOnline}${terakhirTerlihat}${bio}\n🆔 JID: \`${idTampil}\`${ketLid}`;

        let fotoUrl = null;
        if (globalSock) {
            try { 
                fotoUrl = await globalSock.profilePictureUrl(idTampil, 'image'); 
            } catch (e) { }
        }

        let hasil;
        if (fotoUrl) {
            hasil = await safeTG(
                () => tgBot.sendPhoto(TG_GROUP_ID, fotoUrl, { caption: teksInfo, message_thread_id: threadId, parse_mode: 'Markdown' }),
                () => tgBot.sendPhoto(TG_GROUP_ID, fotoUrl, { caption: teksInfo, message_thread_id: threadId })
            );
        } else {
            hasil = await kirimPesanTeksAman(TG_GROUP_ID, `${teksInfo}\n\n_(Tidak ada foto profil / diprivasi)_`, { message_thread_id: threadId, parse_mode: 'Markdown' });
        }
        let idMsgRes = null;
        if (hasil) {
            if (hasil.message_id) idMsgRes = hasil.message_id;
        }
        jadwalkanHapusPerintah(idMsgRes);
        return hasil;
    }

    if (cmd === '/status') {
        const ram = (process.memoryUsage().rss / 1024 / 1024).toFixed(2);
        let txtConn = 'Terputus';
        if (globalSock) txtConn = 'Terhubung';
        
        let txtStealth = 'Nonaktif';
        if (dbConfig.stealthMode) txtStealth = 'Aktif';

        return balasPerintah(`📊 RAM: ${ram} MB\n🕶️ Stealth: ${txtStealth}\n🔌 WA: ${txtConn}\n📁 Batas Media: ${dbConfig.maxMediaMB} MB\n📦 Antrean: ${antreanMediaRingan.length} ringan | ${antreanMediaBerat.length} berat | ${antreanStatus.length} story`);
    }

    if (cmd === '/online') {
        const daftarJid = Object.keys(dbConfig.topik).filter((j) => {
            let ok = true;
            if (j.endsWith('@g.us')) ok = false;
            return ok;
        });
        
        if (daftarJid.length === 0) return balasPerintah(`Belum ada kontak.`);

        const baris = daftarJid.map((j) => {
            const nama = ambilInfoKontak(j, null).nama;
            let st = cacheCurrentStatus.get(j);
            if (!st) st = '❔ Belum diketahui';
            
            let iconDepan = '🔴';
            if (st === '🟢 Online') {
                iconDepan = '🟢';
            } else if (st.includes('Mengetik')) {
                iconDepan = '🟡';
            } else if (st.includes('Merekam')) {
                iconDepan = '🟡';
            }

            return `${iconDepan} ${nama}`;
        });
        return balasPerintah(`📶 *STATUS ONLINE KONTAK*\n\n${baris.join('\n')}`, { parse_mode: 'Markdown' });
    }

    if (cmd === '/mute' && targetJid) {
        if (!dbConfig.muted.includes(targetJid)) dbConfig.muted.push(targetJid);
        await simpanKonfigurasiDB(); return balasPerintah(`🔇 Topik dibisukan.`);
    }
    if (cmd === '/unmute' && targetJid) {
        dbConfig.muted = dbConfig.muted.filter((j) => j !== targetJid);
        await simpanKonfigurasiDB(); return balasPerintah(`🔊 Topik aktif.`);
    }

    if (cmd === '/hapustopik' && targetJid) {
        const threadIdLama = dbConfig.topik[targetJid];
        try { await tgBot.deleteForumTopic(TG_GROUP_ID, threadIdLama); } catch (e) {}
        delete dbConfig.topik[targetJid];
        delete dbConfig.topicInfoMsgs[targetJid];
        dbConfig.muted = dbConfig.muted.filter((j) => j !== targetJid);
        await simpanKonfigurasiDB();
        try { await replyMapCollection.deleteMany({ waJid: targetJid }); } catch (e) {}
        return; 
    }

    if (cmd === '/hapussemuatopik') {
        let argSatu = args[1];
        if (!argSatu) return balasPerintah(`⚠️ Ketik manual: /hapussemuatopik konfirmasi`);
        if (argSatu.toLowerCase() !== 'konfirmasi') return balasPerintah(`⚠️ Ketik manual: /hapussemuatopik konfirmasi`);
        
        const semuaJid = Object.keys(dbConfig.topik);
        await balasPerintah(`🔄 Menghapus ${semuaJid.length} topik...`);

        let berhasil = 0;
        for (const j of semuaJid) {
            try { await tgBot.deleteForumTopic(TG_GROUP_ID, dbConfig.topik[j]); berhasil++; } catch (e) {}
            await delay(300); 
        }
        dbConfig.topik = {}; dbConfig.topicInfoMsgs = {}; dbConfig.muted = [];
        await simpanKonfigurasiDB();
        try { await replyMapCollection.deleteMany({}); } catch (e) {}
        cacheAntiDelete.flushAll();

        return kirimPesanTeksAman(TG_GROUP_ID, `✅ ${berhasil}/${semuaJid.length} topik terhapus.`);
    }

    if (cmd === '/addkata') {
        const kataBaru = teks.slice(cmd.length).trim();
        if (!kataBaru) return balasPerintah(`⚠️ Ketik: \`/addkata kata1,kata2\``, { parse_mode: 'Markdown' });
        const daftarBaru = kataBaru.split(',').map((k) => k.trim().toLowerCase()).filter((x) => x !== '');
        let ditambah = 0;
        for (const k of daftarBaru) {
            if (!dbConfig.kataKunci.includes(k)) { dbConfig.kataKunci.push(k); ditambah++; }
        }
        await simpanKonfigurasiDB(); return balasPerintah(`✅ ${ditambah} kata kunci ditambahkan.`);
    }
    if (cmd === '/listkata') {
        if (dbConfig.kataKunci.length === 0) return balasPerintah(`Belum ada kata kunci.`);
        const daftar = dbConfig.kataKunci.map((k, i) => `${i + 1}. ${k}`).join('\n');
        return balasPerintah(`🔑 *DAFTAR KATA KUNCI*\n\n${daftar}\n\nHapus dgn: /delkata [nomor]`, { parse_mode: 'Markdown' });
    }
    if (cmd === '/delkata') {
        const idx = parseInt(args[1], 10) - 1;
        if (isNaN(idx)) return balasPerintah(`⚠️ Nomor tidak valid.`);
        if (!dbConfig.kataKunci[idx]) return balasPerintah(`⚠️ Nomor tidak valid.`);
        const dihapus = dbConfig.kataKunci.splice(idx, 1);
        await simpanKonfigurasiDB(); return balasPerintah(`✅ "${dihapus[0]}" dihapus.`);
    }
    if (cmd === '/blacklistkata' && targetJid) {
        if (!dbConfig.blacklistKataKunci.includes(targetJid)) dbConfig.blacklistKataKunci.push(targetJid);
        await simpanKonfigurasiDB(); return balasPerintah(`✅ Blacklist kata kunci aktif.`);
    }
    if (cmd === '/unblacklistkata' && targetJid) {
        dbConfig.blacklistKataKunci = dbConfig.blacklistKataKunci.filter((j) => j !== targetJid);
        await simpanKonfigurasiDB(); return balasPerintah(`✅ Blacklist dicabut.`);
    }

    if (cmd === '/nostatus' && targetJid) {
        if (!dbConfig.blacklistStatus.includes(targetJid)) dbConfig.blacklistStatus.push(targetJid);
        await simpanKonfigurasiDB(); return balasPerintah(`✅ Status tidak diunduh.`);
    }
    if (cmd === '/yesstatus' && targetJid) {
        dbConfig.blacklistStatus = dbConfig.blacklistStatus.filter((j) => j !== targetJid);
        await simpanKonfigurasiDB(); return balasPerintah(`✅ Status akan diunduh lagi.`);
    }

    if (cmd === '/login') {
        let nomor = args[1];
        if (!nomor) return balasPerintah(`⚠️ Format: \`/login 628123456789\``, { parse_mode: 'Markdown' });
        nomor = nomor.replace(/[^0-9]/g, '');
        if (nomor.startsWith('0')) nomor = '62' + nomor.slice(1);
        if (!nomor) return balasPerintah(`⚠️ Format: \`/login 628123456789\``, { parse_mode: 'Markdown' });
        if (!globalSock) return balasPerintah(`⚠️ Socket belum siap.`);
        if (globalSock.authState.creds.registered) return balasPerintah(`✅ Sudah login.`);
        if (global.terakhirLoginManual) {
            if (Date.now() - global.terakhirLoginManual < 60000) {
                return balasPerintah(`⏳ Tunggu 1 menit sebelum meminta kode pairing lagi.`);
            }
        }
        global.terakhirLoginManual = Date.now();

        dbConfig.nomor_wa_utama = nomor; await simpanKonfigurasiDB();
        try {
            let kode = await globalSock.requestPairingCode(nomor);
            if (kode) {
                const arr = kode.match(/.{1,4}/g);
                if (arr) kode = arr.join('-');
            }
            return balasPerintah(`🔑 *KODE PAIRING:* \`${kode}\``, { parse_mode: 'Markdown' });
        } catch (e) { return balasPerintah(`❌ Gagal: ${e.message}`); }
    }

    if (cmd === '/restart') {
        await kirimPesanTeksAman(TG_GROUP_ID, `🔄 Merestart bot...`, { message_thread_id: threadId });
        if (keepAliveInterval) { clearInterval(keepAliveInterval); keepAliveInterval = null; }
        if (timerSinkronRiwayat) { clearTimeout(timerSinkronRiwayat); timerSinkronRiwayat = null; }
        stealthEngine.hentikanBeaconJittering();
        schedulerEngine.hentikanScheduler();
        try { if (globalSock) globalSock.end(undefined); } catch (e) {}
        try { await putuskanMTProto(); } catch (e) {}
        try { await mongoClient.close(); } catch (e) {}
        await delay(1000); process.exit(0);
    }

    let isCmdContactOnly = false;
    if (cmd === '/info') isCmdContactOnly = true;
    if (cmd === '/mute') isCmdContactOnly = true;
    if (cmd === '/unmute') isCmdContactOnly = true;
    if (cmd === '/hapustopik') isCmdContactOnly = true;
    if (cmd === '/blacklistkata') isCmdContactOnly = true;
    if (cmd === '/unblacklistkata') isCmdContactOnly = true;
    if (cmd === '/nostatus') isCmdContactOnly = true;
    if (cmd === '/yesstatus') isCmdContactOnly = true;
    if (cmd === '/centangbiru') isCmdContactOnly = true;

    if (teks.startsWith('/')) {
        if (isCmdContactOnly) {
            if (!targetJid) {
                return balasPerintah(`⚠️ Jalankan perintah ini di DALAM topik kontak.`);
            }
        }
    }

    let teksTrim = teks.trim();
    if (!targetJid) {
        if (threadId) {
            if (!teks.startsWith('/')) {
                if (teksTrim !== '') {
                    let isSysTopic = false;
                    for (const v of Object.values(dbConfig.sysTopics)) {
                        if (v === threadId) {
                            isSysTopic = true;
                            break;
                        }
                    }
                    if (!isSysTopic) {
                        return kirimPesanTeksAman(TG_GROUP_ID, `⚠️ Topik tidak terhubung ke WA.`, { message_thread_id: threadId });
                    }
                }
            }
        }
    }

    if (!targetJid) {
        if (!threadId) {
            if (!teks.startsWith('/')) {
                if (teksTrim !== '') return;
            }
        }
    }

    // ---- BALAS STATUS WA DARI TOPIK STATUS WA ----
    if (!targetJid && threadId && threadId === dbConfig.sysTopics.statusWA && msg.reply_to_message && globalSock && !teks.startsWith('/') && teks.trim() !== '') {
        try {
            const targetStatus = await ambilPemetaanReply(msg.reply_to_message.message_id);
            if (targetStatus && targetStatus.waJid === 'status@broadcast' && targetStatus.waMsg && targetStatus.waMsg.key && targetStatus.waMsg.key.participant) {
                const pembuatStatusJid = targetStatus.waMsg.key.participant;
                await stealthEngine.tembakOfflineJIT(globalSock, dbConfig);
                const sentStatusReply = await globalSock.sendMessage(pembuatStatusJid, { text: teks, linkPreview: false }, { quoted: targetStatus.waMsg });
                await stealthEngine.tembakOfflineJIT(globalSock, dbConfig);
                if (sentStatusReply && sentStatusReply.key && sentStatusReply.key.id) {
                    await simpanPemetaanSent(sentStatusReply.key.id, msg.message_id, threadId);
                    await simpanPemetaanReply(msg.message_id, { waJid: pembuatStatusJid, waMsg: sentStatusReply });
                }
                await setTGReaksi(msg.message_id, '✅');
                return;
            }
        } catch (e) {
            await kirimPesanTeksAman(TG_GROUP_ID, `❌ Gagal membalas status: ${e.message}`, { message_thread_id: threadId });
            return;
        }
    }

    // ---- BALAS KE WA (teks & media) DARI TELEGRAM ----
    if (targetJid) {
        if (!globalSock && !teks.startsWith('/')) {
            await kirimPesanTeksAman(TG_GROUP_ID, '⚠️ Koneksi WhatsApp sedang terputus/reconnect. Pesan belum terkirim, silakan kirim ulang beberapa detik lagi.', { message_thread_id: threadId, reply_to_message_id: msg.message_id });
            return;
        }
        if (globalSock) {
            if (!teks.startsWith('/')) {
                
                let msgOptions = { text: teks, linkPreview: false };
                
                let hasMedia = false;
                if (msg.photo) hasMedia = true;
                if (msg.video) hasMedia = true;
                if (msg.document) hasMedia = true;
                if (msg.audio) hasMedia = true;
                if (msg.voice) hasMedia = true;

                try {
                    if (hasMedia) {
                        let fileId;
                        if (msg.photo) fileId = msg.photo[msg.photo.length - 1].file_id;
                        else if (msg.video) fileId = msg.video.file_id;
                        else if (msg.document) fileId = msg.document.file_id;
                        else if (msg.audio) fileId = msg.audio.file_id;
                        else if (msg.voice) fileId = msg.voice.file_id;

                        const fileUrl = await tgBot.getFileLink(fileId);
                        const response = await fetch(fileUrl);
                        const bufArr = await response.arrayBuffer();
                        const buffer = Buffer.from(bufArr);

                        if (msg.photo) {
                            msgOptions = { image: buffer, caption: teks };
                        } else if (msg.video) {
                            msgOptions = { video: buffer, caption: teks };
                        } else if (msg.document) {
                            let mType = msg.document.mime_type;
                            if (!mType) mType = 'application/octet-stream';
                            let fName = msg.document.file_name;
                            if (!fName) fName = 'document';
                            msgOptions = { document: buffer, mimetype: mType, fileName: fName, caption: teks };
                        } else if (msg.audio) {
                            msgOptions = { audio: buffer, mimetype: 'audio/mp4', ptt: false };
                        } else if (msg.voice) {
                            msgOptions = { audio: buffer, mimetype: 'audio/mp4', ptt: true };
                        }
                    }

                    let opsiKirim;
                    if (msg.reply_to_message) {
                        const target = await ambilPemetaanReply(msg.reply_to_message.message_id);
                        if (target && target.waMsg) {
                            if (isSameContactJid(target.waJid, targetJid)) {
                                opsiKirim = { quoted: target.waMsg };
                            }
                        }
                    }

                    await stealthEngine.tembakOfflineJIT(globalSock, dbConfig);
                    
                    const sent = await globalSock.sendMessage(targetJid, msgOptions, opsiKirim);
                    if (sent) {
                        if (sent.key) {
                            if (sent.key.id) {
                                await simpanPemetaanSent(sent.key.id, msg.message_id, threadId);
                                await simpanPemetaanReply(msg.message_id, { waJid: targetJid, waMsg: sent });
                            }
                        }
                    }

                    await stealthEngine.tembakOfflineJIT(globalSock, dbConfig);
                } catch (e) {
                    await kirimPesanTeksAman(TG_GROUP_ID, `❌ Gagal kirim: ${e.message}`, { message_thread_id: threadId });
                }
            }
        }
    }
});

tgBot.on('edited_message', async (msg) => {
    if (msg.chat.id.toString() !== TG_GROUP_ID) return;
    if (msg.from && msg.from.is_bot && msg.from.username !== 'GroupAnonymousBot') return;
    if (!globalSock) return;

    const threadId = msg.message_thread_id;
    let teksBaru = msg.text;
    if (!teksBaru) teksBaru = msg.caption;
    if (!teksBaru) return;
    if (teksBaru.startsWith('/')) return;

    console.log('[EDIT TG DITERIMA] msgId:', msg.message_id, '| from:', msg.from ? msg.from.username : 'unknown');

    const target = await ambilPemetaanReply(msg.message_id);
    if (!target || !target.waMsg || !target.waMsg.key || !target.waMsg.key.id) {
        console.log('[EDIT SKIP] Pemetaan reply untuk msgId tidak ditemukan:', msg.message_id);
        return;
    }

    const editKey = {
        remoteJid: target.waMsg.key.remoteJid ? target.waMsg.key.remoteJid : target.waJid,
        fromMe: true,
        id: target.waMsg.key.id
    };
    if (target.waMsg.key.participant) editKey.participant = target.waMsg.key.participant;

    try {
        cacheEditDariTG.set(editKey.id, teksBaru);
        await stealthEngine.tembakOfflineJIT(globalSock, dbConfig);
        await globalSock.sendMessage(editKey.remoteJid, { text: teksBaru, edit: editKey });
        await stealthEngine.tembakOfflineJIT(globalSock, dbConfig);
        // Pertahankan target.waMsg asli (JANGAN ditimpa resEdit) agar edit ke-2 dst tetap valid
        await simpanPemetaanReply(msg.message_id, {
            waJid: editKey.remoteJid,
            waMsg: target.waMsg
        });
        await setTGReaksi(msg.message_id, '✍️');
    } catch (e) {
        console.error('[EDIT KE WA ERROR]', e.message);
        await kirimPesanTeksAman(
            TG_GROUP_ID,
            `⚠️ Gagal mengedit pesan di WA: ${e.message}\n_(Catatan: WhatsApp hanya mengizinkan edit pesan dalam waktu maksimal 15 menit setelah terkirim)_`,
            { message_thread_id: threadId, reply_to_message_id: msg.message_id, parse_mode: 'Markdown' }
        );
    }
});

tgBot.on('message_reaction', async (reaction) => {
    if (reaction.chat.id.toString() !== TG_GROUP_ID) return;
    if (!globalSock) return;
    
    const target = await ambilPemetaanReply(reaction.message_id);
    if (!target) return;

    let emojiBaru = '';
    if (reaction.new_reaction) {
        const found = reaction.new_reaction.find((r) => r.type === 'emoji');
        if (found) {
            if (found.emoji) emojiBaru = found.emoji;
        }
    }
    
    try {
        await stealthEngine.tembakOfflineJIT(globalSock, dbConfig);
        await globalSock.sendMessage(target.waJid, { react: { text: emojiBaru, key: target.waMsg.key } });
        await stealthEngine.tembakOfflineJIT(globalSock, dbConfig);
    } catch (e) {
        console.error('[REACT KE WA ERROR]', e.message);
    }
});

// =========================================================================
// DISPATCHER & 4 JALUR PEKERJA (MULTI-LANE QUEUE)
// =========================================================================

async function distribusiPesanMasuk(infoPesan, pushName = 'Kontak', isHistory = false, isFromMe = false) {
    let isiPesan = infoPesan.message;
    if (isiPesan) {
        if (isiPesan.ephemeralMessage) isiPesan = isiPesan.ephemeralMessage.message;
    }
    if (isiPesan) {
        if (isiPesan.documentWithCaptionMessage) isiPesan = isiPesan.documentWithCaptionMessage.message;
    }
    if (!isiPesan) return;

    let isViewOnce = false;
    if (isiPesan.viewOnceMessage) isViewOnce = true;
    else if (isiPesan.viewOnceMessageV2) isViewOnce = true;
    else if (isiPesan.viewOnceMessageV2Extension) isViewOnce = true;

    let pesanMedia = null;
    if (!isViewOnce) {
        pesanMedia = isiPesan.imageMessage;
        if (!pesanMedia) pesanMedia = isiPesan.videoMessage;
        if (!pesanMedia) pesanMedia = isiPesan.documentMessage;
        if (!pesanMedia) pesanMedia = isiPesan.audioMessage;
        if (!pesanMedia) pesanMedia = isiPesan.ptvMessage;
        if (!pesanMedia) pesanMedia = isiPesan.stickerMessage;
    }

    if (!pesanMedia) {
        eksekusiJalurVIP(infoPesan, pushName, isHistory, isFromMe).catch((e) => {
            console.error('[JALUR VIP ERROR]', e.message);
        });
        return;
    }

    if (isiPesan.stickerMessage) {
        const taskSticker = {
            idPesan: infoPesan.key.id,
            jalur: 'ringan',
            infoPesan,
            pushName,
            isHistory,
            isFromMe,
            placeholderMsgId: null
        };
        antreanMediaRingan.push(taskSticker);
        pemicuPekerjaMediaRingan();
        return;
    }

    let ukuranBytes = 0;
    if (pesanMedia.fileLength) ukuranBytes = parseInt(pesanMedia.fileLength, 10);

    const batasMaxBytes = dbConfig.maxMediaMB * 1024 * 1024;
    if (ukuranBytes > batasMaxBytes) {
        eksekusiJalurVIP(infoPesan, pushName, isHistory, isFromMe).catch(() => {});
        return;
    }

    let kategoriJalur = 'ringan';
    if (ukuranBytes >= BATAS_JALUR_BERAT_BYTES) {
        kategoriJalur = 'berat';
    }

    let placeholderMsgId = null;
    try {
        placeholderMsgId = await kirimPlaceholderMedia(infoPesan, pushName, isHistory, isFromMe, ukuranBytes);
    } catch (e) {}

    const taskMedia = {
        idPesan: infoPesan.key.id,
        jalur: kategoriJalur,
        infoPesan,
        pushName,
        isHistory,
        isFromMe,
        placeholderMsgId
    };

    await catatTugasKeDB(taskMedia);

    if (kategoriJalur === 'berat') {
        antreanMediaBerat.push(taskMedia);
        pemicuPekerjaMediaBerat();
    } else {
        antreanMediaRingan.push(taskMedia);
        pemicuPekerjaMediaRingan();
    }
}

async function pemicuPekerjaMediaRingan() {
    if (pekerjaRinganAktif) return;
    pekerjaRinganAktif = true;
    try {
        while (antreanMediaRingan.length > 0) {
            let idx = antreanMediaRingan.findIndex(t => !t.isHistory);
            if (idx === -1) idx = 0;
            const task = antreanMediaRingan.splice(idx, 1)[0];

            try {
                await withTimeout(eksekusiUnduhKirimMedia(task), 180000, 'MediaRingan');
            } catch (e) {
                console.error('[PEKERJA RINGAN ERROR]', e.message);
            } finally {
                await hapusTugasDariDB(task.idPesan);
            }
            await delay(400);
        }
    } finally {
        pekerjaRinganAktif = false;
        perbaruiStatusTelegram(statusHpSaatIni);
    }
}

async function pemicuPekerjaMediaBerat() {
    if (pekerjaBeratAktif) return;
    pekerjaBeratAktif = true;
    try {
        while (antreanMediaBerat.length > 0) {
            const task = antreanMediaBerat.shift();
            try {
                await withTimeout(eksekusiUnduhKirimMedia(task), 900000, 'MediaBerat');
            } catch (e) {
                console.error('[PEKERJA BERAT ERROR]', e.message);
            } finally {
                await hapusTugasDariDB(task.idPesan);
                if (global.gc) global.gc();
            }
            await delay(1500);
        }
    } finally {
        pekerjaBeratAktif = false;
        perbaruiStatusTelegram(statusHpSaatIni);
    }
}

async function pemicuPekerjaStatus() {
    if (pekerjaStatusAktif) return;
    pekerjaStatusAktif = true;
    try {
        while (antreanStatus.length > 0) {
            const infoStatus = antreanStatus.shift();
            try {
                await withTimeout(prosesStatusBroadcast(infoStatus), 90000, 'KirimStatus');
            } catch (e) {
                console.error('[PEKERJA STATUS ERROR]', e.message);
            }
            await delay(2000); 
        }
    } finally {
        pekerjaStatusAktif = false;
        perbaruiStatusTelegram(statusHpSaatIni);
    }
}

// =========================================================================
// EKSEKUSI PENGIRIMAN PER JALUR
// =========================================================================

function rakitKonteksPesan(infoPesan, isiPesan, pushName, isHistory, isFromMe) {
    const idPengirim = infoPesan.key.remoteJid;
    let awalan = '';
    if (isHistory) awalan = '🕰️ [Riwayat] ';

    const infoUtama = ambilInfoKontak(idPengirim, pushName);
    let infoPengirimAsli = infoUtama;
    if (infoUtama.isGrup) {
        if (infoPesan.key.participant) {
            infoPengirimAsli = ambilInfoKontak(infoPesan.key.participant, infoPesan.pushName);
        }
    }
    
    let namaPengirimFinal = infoPengirimAsli.nama;
    if (isFromMe) namaPengirimFinal = 'Anda';

    let prefixArah = '';
    if (isFromMe) {
        prefixArah = `📤 *Anda:*\n`;
    } else if (infoUtama.isGrup) {
        prefixArah = `👤 *[${infoPengirimAsli.nama}]*:\n`;
    }

    const tipePesan = Object.keys(isiPesan).find((k) => {
        let ok = true;
        if (k === 'senderKeyDistributionMessage') ok = false;
        if (k === 'messageContextInfo') ok = false;
        return ok;
    });

    let teksKonten = isiPesan.conversation;
    if (!teksKonten) teksKonten = isiPesan.extendedTextMessage?.text;
    if (!teksKonten) {
        if (tipePesan) {
            const tObj = isiPesan[tipePesan];
            if (tObj) {
                if (tObj.caption) teksKonten = tObj.caption;
            }
        }
    }
    if (!teksKonten) teksKonten = '';

    let contextInfo = isiPesan.extendedTextMessage?.contextInfo;
    if (!contextInfo) contextInfo = isiPesan.imageMessage?.contextInfo;
    if (!contextInfo) contextInfo = isiPesan.videoMessage?.contextInfo;
    if (!contextInfo) contextInfo = isiPesan.documentMessage?.contextInfo;
    if (!contextInfo) contextInfo = isiPesan.stickerMessage?.contextInfo;
    if (!contextInfo) contextInfo = isiPesan.audioMessage?.contextInfo;

    let quoteBlock = '';
    let botJid = '';
    if (globalSock) {
        if (globalSock.user) {
            if (globalSock.user.id) {
                botJid = globalSock.user.id.split(':')[0] + '@s.whatsapp.net';
            }
        }
    }
    
    const groupIdBersih = TG_GROUP_ID.toString().replace('-100', '');
    const buatLinkTelegram = (tId, msgId) => {
        let ok = false;
        if (tId) {
            if (msgId) ok = true;
        }
        if (!ok) return '';
        return `https://t.me/c/${groupIdBersih}/${tId}/${msgId}`;
    };

    const labelKontenQuoted = (qm) => {
        if (!qm) return '[Pesan]';
        if (qm.conversation) return qm.conversation;
        if (qm.extendedTextMessage) {
            if (qm.extendedTextMessage.text) return qm.extendedTextMessage.text;
        }
        if (qm.imageMessage) {
            if (qm.imageMessage.caption) return '[Foto] ' + qm.imageMessage.caption;
            return '[Foto]';
        }
        if (qm.videoMessage) {
            if (qm.videoMessage.caption) return '[Video] ' + qm.videoMessage.caption;
            return '[Video]';
        }
        if (qm.documentMessage) {
            let dName = qm.documentMessage.fileName;
            if (!dName) dName = '';
            return '[Dokumen] ' + dName.trim();
        }
        if (qm.audioMessage) {
            if (qm.audioMessage.ptt) return '[Voice Note]';
            return '[Audio]';
        }
        return '[Media]';
    };

    if (contextInfo) {
        if (contextInfo.quotedMessage) {
            let isQuoteStatus = false;
            if (contextInfo.remoteJid === 'status@broadcast') isQuoteStatus = true;
            
            const labelKonten = labelKontenQuoted(contextInfo.quotedMessage);

            if (isQuoteStatus) {
                const statMem = statusMemory.get(contextInfo.stanzaId);
                let isiStatus = labelKonten;
                if (labelKonten === '[Pesan]') {
                    if (statMem) {
                        if (statMem.teks) isiStatus = statMem.teks;
                        else isiStatus = '[Media Status]';
                    } else {
                        isiStatus = '[Media Status]';
                    }
                }
                const linkStatus = buatLinkTelegram(dbConfig.sysTopics.statusWA, cacheWaMsgToTg.get(contextInfo.stanzaId));
                let infoAudiens = `\n> ℹ️ _Data audiens/viewer status ini tidak tersimpan_`;
                if (statMem) {
                    let lenAud = '?';
                    if (statMem.audience) lenAud = statMem.audience.length;
                    let lenView = 0;
                    if (statMem.viewers) lenView = statMem.viewers.length;
                    infoAudiens = `\n> 🔒 Diizinkan lihat: ${lenAud} kontak | 👀 Sudah lihat: ${lenView} kontak`;
                }

                let qStr = `> 📝 *Membalas Status`;
                if (contextInfo.participant === botJid) qStr += ' Anda';
                qStr += `:*\n> _"${isiStatus}"_`;
                qStr += infoAudiens;
                if (linkStatus) qStr += `\n> 🔗 [Lihat status](${linkStatus})\n\n`;
                else qStr += '\n\n';
                quoteBlock = qStr;
            } else {
                let infoPengirimQuoted = null;
                if (contextInfo.participant) {
                    infoPengirimQuoted = ambilInfoKontak(contextInfo.participant, null);
                }
                let labelPengirim = namaPengirimFinal;
                if (infoPengirimQuoted) labelPengirim = infoPengirimQuoted.nama;
                
                const linkQuoted = buatLinkTelegram(dbConfig.topik[idPengirim], cacheWaMsgToTg.get(contextInfo.stanzaId));
                let qStr = `> 📝 *Membalas ${labelPengirim}:*\n> _${labelKonten}_\n`;
                if (linkQuoted) qStr += `> 🔗 [Lihat pesan asli](${linkQuoted})\n\n`;
                else qStr += '\n';
                quoteBlock = qStr;
            }
        }
    }

    let mentionedList = [];
    if (contextInfo) {
        if (contextInfo.mentionedJid) mentionedList = contextInfo.mentionedJid;
    }
    
    let isMentioned = false;
    if (mentionedList.includes(botJid)) isMentioned = true;

    let isReplyToMe = false;
    if (contextInfo) {
        if (contextInfo.participant === botJid) {
            if (!isFromMe) isReplyToMe = true;
        }
    }

    let tagNotice = '';
    if (isMentioned) {
        const namaList = mentionedList.map((j) => ambilInfoKontak(j, null).nama).join(', ');
        tagNotice += `🔖 *Men-tag:* ${namaList}\n🔔 *[ANDA DI-MENTION]*\n\n`;
    } else if (isReplyToMe) {
        tagNotice += `🔔 *[PESAN ANDA DIBALAS]*\n\n`;
    } else if (mentionedList.length > 0) {
        const namaList = mentionedList.map((j) => ambilInfoKontak(j, null).nama).join(', ');
        tagNotice += `🔖 *Men-tag:* ${namaList}\n\n`;
    }

    return {
        idPengirim,
        awalan,
        infoUtama,
        namaPengirimFinal,
        prefixArah,
        tipePesan,
        teksKonten,
        quoteBlock,
        tagNotice,
        isMentioned,
        isReplyToMe
    };
}

async function kirimPlaceholderMedia(infoPesan, pushName, isHistory, isFromMe, ukuranBytes) {
    const idPengirim = infoPesan.key.remoteJid;
    if (dbConfig.muted.includes(idPengirim)) return null;

    const threadIdTarget = await pastikanTopik(idPengirim, pushName);
    if (!threadIdTarget) return null;

    let isiPesan = infoPesan.message;
    if (isiPesan.ephemeralMessage) isiPesan = isiPesan.ephemeralMessage.message;
    if (isiPesan.documentWithCaptionMessage) isiPesan = isiPesan.documentWithCaptionMessage.message;

    const ctx = rakitKonteksPesan(infoPesan, isiPesan, pushName, isHistory, isFromMe);
    cacheAntiDelete.set(infoPesan.key.id, { teks: ctx.teksKonten, tipe: ctx.tipePesan, pengirim: ctx.namaPengirimFinal, isGrup: ctx.infoUtama.isGrup });

    if (!isFromMe) {
        if (!isHistory) cacheLastMsg.set(idPengirim, infoPesan);
    }

    let jenisLabel = 'Media';
    if (isiPesan.imageMessage) jenisLabel = 'Foto';
    else if (isiPesan.videoMessage) jenisLabel = 'Video';
    else if (isiPesan.ptvMessage) jenisLabel = 'Video Bulat';
    else if (isiPesan.audioMessage) jenisLabel = 'Audio/VN';
    else if (isiPesan.documentMessage) {
        let fn = 'Dokumen';
        if (isiPesan.documentMessage.fileName) fn = isiPesan.documentMessage.fileName;
        jenisLabel = `Dokumen (${fn})`;
    }

    let infoUkuran = '';
    if (ukuranBytes > 0) {
        const mb = (ukuranBytes / (1024 * 1024)).toFixed(1);
        infoUkuran = ` [${mb} MB]`;
    }

    let ketCaption = '';
    if (ctx.teksKonten) ketCaption = `\n💬 ${ctx.teksKonten}`;

    const teksPlaceholder = `${ctx.tagNotice}${ctx.awalan}${ctx.prefixArah}${ctx.quoteBlock}⏳ *[Mengunduh ${jenisLabel}${infoUkuran}...]*${ketCaption}`;

    const hasil = await kirimKeTopik({ jid: idPengirim }, (tId) => 
        kirimPesanTeksAman(TG_GROUP_ID, teksPlaceholder, { message_thread_id: tId, parse_mode: 'Markdown' })
    );

    if (hasil) {
        if (hasil.message_id) {
            simpanPemetaanReply(hasil.message_id, { waJid: idPengirim, waMsg: { key: infoPesan.key, message: infoPesan.message } });
            cacheWaMsgToTg.set(infoPesan.key.id, hasil.message_id);
            return hasil.message_id;
        }
    }
    return null;
}

async function unduhMediaDenganRetry(pesanMedia, tipeUnduh, idPengirim) {
    let isPlaintext = false;
    if (idPengirim) {
        if (idPengirim.endsWith('@newsletter')) isPlaintext = true;
    }
    if (!pesanMedia.mediaKey) isPlaintext = true;

    if (isPlaintext) {
        let targetUrl = pesanMedia.url;
        if (!targetUrl) {
            if (pesanMedia.directPath) targetUrl = 'https://mmg.whatsapp.net' + pesanMedia.directPath;
        }
        if (!targetUrl) throw new Error('URL media saluran tidak ditemukan.');
        const res = await fetch(targetUrl);
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const arrBuf = await res.arrayBuffer();
        return { isBuffer: true, data: Buffer.from(arrBuf) };
    }

    let lastErr = null;
    for (let percobaan = 1; percobaan <= 3; percobaan++) {
        try {
            const stream = await downloadContentFromMessage(pesanMedia, tipeUnduh);
            return { isBuffer: false, data: stream };
        } catch (e) {
            lastErr = e;
            await delay(percobaan * 2500);
        }
    }
    throw lastErr;
}

async function eksekusiUnduhKirimMedia(task) {
    const { infoPesan, pushName, isHistory, isFromMe, placeholderMsgId } = task;
    const idPengirim = infoPesan.key.remoteJid;
    if (dbConfig.muted.includes(idPengirim)) return;

    const threadIdTarget = await pastikanTopik(idPengirim, pushName);

    let isiPesan = infoPesan.message;
    if (isiPesan.ephemeralMessage) isiPesan = isiPesan.ephemeralMessage.message;
    if (isiPesan.documentWithCaptionMessage) isiPesan = isiPesan.documentWithCaptionMessage.message;

    if (isiPesan.stickerMessage) {
        try {
            const ctx = rakitKonteksPesan(infoPesan, isiPesan, pushName, isHistory, isFromMe);
            if (ctx.prefixArah) {
                await kirimKeTopik({ jid: idPengirim }, (tId) => kirimPesanTeksAman(TG_GROUP_ID, ctx.prefixArah.trim(), { message_thread_id: tId, parse_mode: 'Markdown' }));
            }
            const stream = await downloadContentFromMessage(isiPesan.stickerMessage, 'sticker');
            const buffer = await streamKeBuffer(stream);
            const hasilStiker = await kirimKeTopik({ jid: idPengirim }, (tId) => 
                safeTG(() => tgBot.sendSticker(TG_GROUP_ID, buffer, { message_thread_id: tId }, { filename: 'sticker.webp', contentType: 'image/webp' }))
            );
            if (hasilStiker) {
                if (hasilStiker.message_id) {
                    simpanPemetaanReply(hasilStiker.message_id, { waJid: idPengirim, waMsg: { key: infoPesan.key, message: infoPesan.message } });
                    cacheWaMsgToTg.set(infoPesan.key.id, hasilStiker.message_id);
                }
            }
        } catch (e) { console.error('[STIKER ERROR]', e.message); }
        return;
    }

    const ctx = rakitKonteksPesan(infoPesan, isiPesan, pushName, isHistory, isFromMe);

    let pesanMedia = isiPesan.imageMessage;
    if (!pesanMedia) pesanMedia = isiPesan.videoMessage;
    if (!pesanMedia) pesanMedia = isiPesan.documentMessage;
    if (!pesanMedia) pesanMedia = isiPesan.audioMessage;
    if (!pesanMedia) pesanMedia = isiPesan.ptvMessage;
    if (!pesanMedia) return;

    let ukuranBytes = 0;
    if (pesanMedia.fileLength) ukuranBytes = parseInt(pesanMedia.fileLength, 10);

    let tipeUnduh = '';
    let namaFileFinal = `media_${infoPesan.key.id}`;
    let mimeTypeFinal = 'application/octet-stream';

    if (isiPesan.imageMessage) {
        tipeUnduh = 'image';
        namaFileFinal = `foto_${infoPesan.key.id}.jpg`;
        if (isiPesan.imageMessage.mimetype) mimeTypeFinal = isiPesan.imageMessage.mimetype;
        else mimeTypeFinal = 'image/jpeg';
    } else if (isiPesan.videoMessage) {
        tipeUnduh = 'video';
        namaFileFinal = `video_${infoPesan.key.id}.mp4`;
        if (isiPesan.videoMessage.mimetype) mimeTypeFinal = isiPesan.videoMessage.mimetype;
        else mimeTypeFinal = 'video/mp4';
    } else if (isiPesan.ptvMessage) {
        tipeUnduh = 'video';
        namaFileFinal = `video_${infoPesan.key.id}.mp4`;
        if (isiPesan.ptvMessage.mimetype) mimeTypeFinal = isiPesan.ptvMessage.mimetype;
        else mimeTypeFinal = 'video/mp4';
    } else if (isiPesan.documentMessage) {
        tipeUnduh = 'document';
        if (isiPesan.documentMessage.fileName) namaFileFinal = isiPesan.documentMessage.fileName;
        else namaFileFinal = `dokumen_${infoPesan.key.id}`;
        if (isiPesan.documentMessage.mimetype) mimeTypeFinal = isiPesan.documentMessage.mimetype;
        else mimeTypeFinal = 'application/octet-stream';
    } else if (isiPesan.audioMessage) {
        tipeUnduh = 'audio';
        const isPTT = isiPesan.audioMessage.ptt;
        namaFileFinal = `audio_${infoPesan.key.id}.${isPTT ? 'ogg' : 'mp3'}`;
        if (isiPesan.audioMessage.mimetype) mimeTypeFinal = isiPesan.audioMessage.mimetype;
        else {
            if (isPTT) mimeTypeFinal = 'audio/ogg';
            else mimeTypeFinal = 'audio/mpeg';
        }
    }

    const teksCaption = `${ctx.tagNotice}${ctx.awalan}${ctx.prefixArah}${ctx.quoteBlock}${ctx.teksKonten}`;
    const fileOpts = { filename: namaFileFinal, contentType: mimeTypeFinal };

    try {
        let hasilKirim = null;
        let isMediaRaksasa = false;
        if (ukuranBytes > 20 * 1024 * 1024) isMediaRaksasa = true;

        if (isMediaRaksasa) {
            const tempFilePath = path.join(os.tmpdir(), namaFileFinal);
            let writeStream = null;
            try {
                const dlRes = await unduhMediaDenganRetry(pesanMedia, tipeUnduh, idPengirim);
                if (dlRes.isBuffer) {
                    fs.writeFileSync(tempFilePath, dlRes.data);
                } else {
                    writeStream = fs.createWriteStream(tempFilePath);
                    const stream = dlRes.data;
                    await new Promise((resolve, reject) => {
                        stream.on('data', (chunk) => writeStream.write(chunk));
                        stream.on('end', () => writeStream.end());
                        writeStream.on('finish', resolve);
                        writeStream.on('error', (err) => {
                            try { writeStream.destroy(); } catch (e) {}
                            reject(err);
                        });
                        stream.on('error', (err) => {
                            try { writeStream.destroy(); } catch (e) {}
                            reject(err);
                        });
                    });
                }

                const cekUkuranFisik = fs.statSync(tempFilePath).size;
                const cMb = Math.round(cekUkuranFisik / 1024 / 1024);
                
                if (placeholderMsgId) {
                    await editPesanTeksAman(`${ctx.tagNotice}${ctx.awalan}${ctx.prefixArah}${ctx.quoteBlock}🚀 *[Mengunggah file (${cMb} MB) ke Telegram via MTProto...]*`, { 
                        chat_id: TG_GROUP_ID, 
                        message_id: placeholderMsgId, 
                        parse_mode: 'Markdown' 
                    });
                }

                let targetThreadId = dbConfig.sysTopics.audit;
                if (threadIdTarget) targetThreadId = threadIdTarget;
                
                hasilKirim = await uploadBesarMTProto(tempFilePath, namaFileFinal, mimeTypeFinal, teksCaption, TG_GROUP_ID, targetThreadId, placeholderMsgId);
            } finally {
                if (fs.existsSync(tempFilePath)) {
                    try { fs.unlinkSync(tempFilePath); } catch (e) {}
                }
            }
        } else {
            const dlRes = await unduhMediaDenganRetry(pesanMedia, tipeUnduh, idPengirim);
            const buffer = dlRes.isBuffer ? dlRes.data : await streamKeBuffer(dlRes.data);

            const tgOpts = { caption: teksCaption, parse_mode: 'Markdown' };
            const tgOptsPlain = { caption: teksCaption };

            if (tipeUnduh === 'image') {
                hasilKirim = await kirimKeTopik({ jid: idPengirim }, (tId) => 
                    safeTG(
                        () => tgBot.sendPhoto(TG_GROUP_ID, buffer, { ...tgOpts, message_thread_id: tId }, fileOpts),
                        () => tgBot.sendPhoto(TG_GROUP_ID, buffer, { ...tgOptsPlain, message_thread_id: tId }, fileOpts)
                    )
                );
            } else if (tipeUnduh === 'video') {
                hasilKirim = await kirimKeTopik({ jid: idPengirim }, (tId) => 
                    safeTG(
                        () => tgBot.sendVideo(TG_GROUP_ID, buffer, { ...tgOpts, message_thread_id: tId }, fileOpts),
                        () => tgBot.sendVideo(TG_GROUP_ID, buffer, { ...tgOptsPlain, message_thread_id: tId }, fileOpts)
                    )
                );
            } else if (tipeUnduh === 'audio') {
                let isPttAudio = false;
                if (isiPesan.audioMessage) {
                    if (isiPesan.audioMessage.ptt) isPttAudio = true;
                }
                if (isPttAudio) {
                    hasilKirim = await kirimKeTopik({ jid: idPengirim }, (tId) => 
                        safeTG(
                            () => tgBot.sendVoice(TG_GROUP_ID, buffer, { ...tgOpts, message_thread_id: tId }, fileOpts),
                            () => tgBot.sendVoice(TG_GROUP_ID, buffer, { ...tgOptsPlain, message_thread_id: tId }, fileOpts)
                        )
                    );
                } else {
                    hasilKirim = await kirimKeTopik({ jid: idPengirim }, (tId) => 
                        safeTG(
                            () => tgBot.sendAudio(TG_GROUP_ID, buffer, { ...tgOpts, message_thread_id: tId }, fileOpts),
                            () => tgBot.sendAudio(TG_GROUP_ID, buffer, { ...tgOptsPlain, message_thread_id: tId }, fileOpts)
                        )
                    );
                }
            } else {
                hasilKirim = await kirimKeTopik({ jid: idPengirim }, (tId) => 
                    safeTG(
                        () => tgBot.sendDocument(TG_GROUP_ID, buffer, { ...tgOpts, message_thread_id: tId }, fileOpts),
                        () => tgBot.sendDocument(TG_GROUP_ID, buffer, { ...tgOptsPlain, message_thread_id: tId }, fileOpts)
                    )
                );
            }
        }

        if (hasilKirim) {
            if (hasilKirim.message_id) {
                await simpanPemetaanReply(hasilKirim.message_id, { waJid: idPengirim, waMsg: { key: infoPesan.key, message: infoPesan.message } });
                await simpanPemetaanSent(infoPesan.key.id, hasilKirim.message_id, threadIdTarget, {
                    isMedia: true,
                    prefixHeader: `${ctx.tagNotice}${ctx.awalan}${ctx.prefixArah}${ctx.quoteBlock}`
                });
                if (placeholderMsgId) {
                    try { await tgBot.deleteMessage(TG_GROUP_ID, placeholderMsgId); } catch (e) {}
                }
            }
        }

        await cekKataKunci(idPengirim, isFromMe, isHistory, ctx.namaPengirimFinal, ctx.teksKonten, hasilKirim);
        let ttKonten = ctx.teksKonten;
        if (!ttKonten) ttKonten = '[Media]';
        await notifikasiMentionDiri(ctx.isMentioned, ctx.isReplyToMe, idPengirim, hasilKirim, ctx.infoUtama, ttKonten);
    } catch (dlErr) {
        if (placeholderMsgId) {
            await editPesanTeksAman(`${ctx.tagNotice}${ctx.awalan}${ctx.prefixArah}${ctx.quoteBlock}⚠️ *[Gagal mengunduh media dari WA: ${dlErr.message}]*\n💬 ${ctx.teksKonten}`, {
                chat_id: TG_GROUP_ID,
                message_id: placeholderMsgId,
                parse_mode: 'Markdown'
            });
        }
    }
}

async function eksekusiJalurVIP(infoPesan, pushName, isHistory, isFromMe = false) {
    const idPengirim = infoPesan.key.remoteJid;
    if (dbConfig.muted.includes(idPengirim)) return;

    let threadIdTarget = null;
    try {
        threadIdTarget = await pastikanTopik(idPengirim, pushName);
    } catch (e) {}

    const kirim = async (fn) => {
        let hasil = null;
        if (threadIdTarget) hasil = await kirimKeTopik({ jid: idPengirim }, fn);
        else hasil = await kirimKeTopik({ sysKey: 'audit' }, fn); 

        if (hasil) {
            if (hasil.message_id) {
                if (threadIdTarget) {
                    await simpanPemetaanReply(hasil.message_id, { waJid: idPengirim, waMsg: { key: infoPesan.key, message: infoPesan.message } });
                    await simpanPemetaanSent(infoPesan.key.id, hasil.message_id, threadIdTarget, { isMedia: false });
                }
            }
        }
        return hasil;
    };

    let isiPesan = infoPesan.message;
    if (isiPesan) {
        if (isiPesan.ephemeralMessage) isiPesan = isiPesan.ephemeralMessage.message;
    }
    if (isiPesan) {
        if (isiPesan.documentWithCaptionMessage) isiPesan = isiPesan.documentWithCaptionMessage.message;
    }
    if (!isiPesan) return; 

    if (!isFromMe) {
        if (!isHistory) {
            cacheLastMsg.set(idPengirim, infoPesan);
        }
    }

    let isViewOnce = false;
    if (isiPesan.viewOnceMessage) { 
        isViewOnce = true; 
        isiPesan = isiPesan.viewOnceMessage.message; 
    } else if (isiPesan.viewOnceMessageV2) { 
        isViewOnce = true; 
        isiPesan = isiPesan.viewOnceMessageV2.message; 
    } else if (isiPesan.viewOnceMessageV2Extension) { 
        isViewOnce = true; 
        isiPesan = isiPesan.viewOnceMessageV2Extension.message; 
    }

    let adaViewOnceLagi = false;
    if (isiPesan.imageMessage) {
        if (isiPesan.imageMessage.viewOnce) adaViewOnceLagi = true;
    }
    if (isiPesan.videoMessage) {
        if (isiPesan.videoMessage.viewOnce) adaViewOnceLagi = true;
    }
    if (isiPesan.audioMessage) {
        if (isiPesan.audioMessage.viewOnce) adaViewOnceLagi = true;
    }
    if (adaViewOnceLagi) isViewOnce = true;

    const ctx = rakitKonteksPesan(infoPesan, isiPesan, pushName, isHistory, isFromMe);
    if (!ctx.tipePesan) return;

    if (isiPesan.reactionMessage) {
        let emoji = isiPesan.reactionMessage.text;
        if (!emoji) emoji = '';
        const targetId = isiPesan.reactionMessage.key.id;
        
        const statMem = statusMemory.get(targetId);
        if (statMem) {
            if (statMem.isMyOwn) {
                let labelEmoji = emoji;
                if (!labelEmoji) labelEmoji = '(mencabut reaksi)';
                let txtStat = statMem.teks;
                if (!txtStat) txtStat = 'Media';

                await kirim((tId) => kirimPesanTeksAman(TG_GROUP_ID, `${ctx.awalan}🌟 *[Reaksi ${labelEmoji} dari ${ctx.namaPengirimFinal}]* pada status Anda:\n👉 _"${txtStat}"_`, { message_thread_id: tId, parse_mode: 'Markdown' }));
                return;
            }
        }

        const dataAsli = cacheAntiDelete.get(targetId);
        let tgTargetMsgId = cacheWaMsgToTg.get(targetId);
        if (!tgTargetMsgId) {
            const mData = msgMapCache.get(targetId);
            if (mData) tgTargetMsgId = mData.tgMsgId;
        }

        if (emoji) {
            if (tgTargetMsgId) await setTGReaksi(tgTargetMsgId, emoji);
        }

        let labelEmoji = emoji;
        if (!labelEmoji) labelEmoji = '(dihapus)';
        
        let txtRef = '(pesan/media tidak tercatat)';
        if (dataAsli) {
            if (dataAsli.teks) txtRef = dataAsli.teks;
        }

        await kirim((tId) => kirimPesanTeksAman(TG_GROUP_ID, `${ctx.awalan}[Reaksi ${labelEmoji} dari ${ctx.namaPengirimFinal}] pada: "_${txtRef}_"`, { message_thread_id: tId, parse_mode: 'Markdown' }));
        return;
    }

    if (isViewOnce) {
        let jMedia = 'Media';
        if (isiPesan.imageMessage) jMedia = 'Foto';
        else if (isiPesan.videoMessage) jMedia = 'Video';
        else if (isiPesan.audioMessage) jMedia = 'Pesan Suara';
        
        let waktuStamp = Date.now();
        if (infoPesan.messageTimestamp) waktuStamp = infoPesan.messageTimestamp * 1000;
        const waktuStr = waktuLokal(new Date(waktuStamp));

        const teksVO = `${ctx.awalan}👁️ *PESAN SEKALI-LIHAT (${jMedia.toUpperCase()})*\n\n👤 *Dari:* ${ctx.namaPengirimFinal}\n🕒 *Waktu:* ${waktuStr}\n\nℹ️ _Sistem keamanan server WhatsApp terbaru telah memblokir pengunduhan jenis pesan ini untuk aplikasi pihak ketiga._`;
        
        await kirim((tId) => kirimPesanTeksAman(TG_GROUP_ID, teksVO, { message_thread_id: tId, parse_mode: 'Markdown' }));
        return;
    }

    if (isiPesan.locationMessage) {
        const loc = isiPesan.locationMessage;
        await kirim((tId) => safeTG(() => tgBot.sendLocation(TG_GROUP_ID, loc.degreesLatitude, loc.degreesLongitude, { message_thread_id: tId })));
        if (loc.name) await kirim((tId) => kirimPesanTeksAman(TG_GROUP_ID, `📍 ${loc.name}`, { message_thread_id: tId }));
        return;
    }
    if (isiPesan.liveLocationMessage) {
        await kirim((tId) => kirimPesanTeksAman(TG_GROUP_ID, `${ctx.awalan}📍 Membagikan lokasi langsung (tidak diteruskan real-time).`, { message_thread_id: tId }));
        return;
    }

    let isContact = false;
    if (isiPesan.contactMessage) isContact = true;
    if (isiPesan.contactsArrayMessage) isContact = true;

    if (isContact) {
        let daftarKontak = [];
        if (isiPesan.contactMessage) {
            daftarKontak = [isiPesan.contactMessage];
        } else {
            if (isiPesan.contactsArrayMessage.contacts) {
                daftarKontak = isiPesan.contactsArrayMessage.contacts;
            }
        }

        for (const c of daftarKontak) {
            const vc = parseVCard(c.vcard);
            if (vc) {
                if (vc.nama) {
                    for (const nomor of vc.nomorList) {
                        const kemungkinanJid = `${nomor}@s.whatsapp.net`;
                        if (dbConfig.topik[kemungkinanJid]) await renameTopikJikaPerlu(kemungkinanJid, vc.nama, false);
                    }
                }
            }
        }
        
        let msgLabel = `👥 Membagikan ${daftarKontak.length} kontak`;
        if (isiPesan.contactMessage) {
            msgLabel = `👤 Membagikan kontak: *${isiPesan.contactMessage.displayName}*`;
        }
        
        await kirim((tId) => kirimPesanTeksAman(TG_GROUP_ID, `${ctx.awalan}${ctx.prefixArah}${msgLabel}`, { message_thread_id: tId, parse_mode: 'Markdown' }));
        return;
    }

    let pollMsg = null;
    if (isiPesan.pollCreationMessage) pollMsg = isiPesan.pollCreationMessage;
    if (isiPesan.pollCreationMessageV3) pollMsg = isiPesan.pollCreationMessageV3;

    if (pollMsg) {
        let arrOpsi = [];
        if (pollMsg.options) arrOpsi = pollMsg.options;
        const daftarOpsi = arrOpsi.map((o) => '• ' + o.optionName).join('\n');
        await kirim((tId) => kirimPesanTeksAman(TG_GROUP_ID, `${ctx.awalan}${ctx.prefixArah}📊 *Polling:* ${pollMsg.name}\n${daftarOpsi}`, { message_thread_id: tId, parse_mode: 'Markdown' }));
        return;
    }

    cacheAntiDelete.set(infoPesan.key.id, { teks: ctx.teksKonten, tipe: ctx.tipePesan, pengirim: ctx.namaPengirimFinal, isGrup: ctx.infoUtama.isGrup });

    let pesanMedia = isiPesan.imageMessage;
    if (!pesanMedia) pesanMedia = isiPesan.videoMessage;
    if (!pesanMedia) pesanMedia = isiPesan.documentMessage;
    if (!pesanMedia) pesanMedia = isiPesan.audioMessage;
    if (!pesanMedia) pesanMedia = isiPesan.ptvMessage;

    if (pesanMedia) {
        let ukuranBytes = 0;
        if (pesanMedia.fileLength) ukuranBytes = parseInt(pesanMedia.fileLength, 10);
        const mathMb = Math.round(ukuranBytes / 1024 / 1024);
        const fallbackGagalBesar = `⚠️ [Media ${mathMb}MB dilewati (Batas: ${dbConfig.maxMediaMB}MB)]`;
        const tBlock = `${ctx.tagNotice}${ctx.awalan}${ctx.prefixArah}${ctx.quoteBlock}${fallbackGagalBesar}\n💬 ${ctx.teksKonten}`;
        const hasilKirim = await kirim((tId) => kirimPesanTeksAman(TG_GROUP_ID, tBlock, { message_thread_id: tId, parse_mode: 'Markdown' }));
        
        let tKontenF = ctx.teksKonten;
        if (!tKontenF) tKontenF = '[Media Besar]';
        await notifikasiMentionDiri(ctx.isMentioned, ctx.isReplyToMe, idPengirim, hasilKirim, ctx.infoUtama, tKontenF);
        return;
    }

    if (ctx.teksKonten.trim() !== '') {
        const tb = `${ctx.tagNotice}${ctx.awalan}${ctx.prefixArah}${ctx.quoteBlock}💬 ${ctx.teksKonten}`;
        const hasilKirim = await kirim((tId) => kirimPesanTeksAman(TG_GROUP_ID, tb, { message_thread_id: tId, parse_mode: 'Markdown' }));
        await cekKataKunci(idPengirim, isFromMe, isHistory, ctx.namaPengirimFinal, ctx.teksKonten, hasilKirim);
        await notifikasiMentionDiri(ctx.isMentioned, ctx.isReplyToMe, idPengirim, hasilKirim, ctx.infoUtama, ctx.teksKonten);
    }
}

async function prosesStatusBroadcast(infoPesan) {
    const isMyOwn = infoPesan.key.fromMe;
    const statusMsg = unwrapMessageContent(infoPesan.message);
    if (!statusMsg) return;

    const infoPembuat = isMyOwn ? { nama: 'ANDA SENDIRI' } : ambilInfoKontak(infoPesan.key.participant, infoPesan.pushName);
    
    let teksKonten = statusMsg.conversation;
    if (!teksKonten) teksKonten = statusMsg.extendedTextMessage?.text;
    if (!teksKonten) teksKonten = statusMsg.imageMessage?.caption;
    if (!teksKonten) teksKonten = statusMsg.videoMessage?.caption;
    if (!teksKonten) teksKonten = statusMsg.ptvMessage?.caption;
    if (!teksKonten) teksKonten = statusMsg.documentMessage?.caption;
    if (!teksKonten) teksKonten = '';

    let pesanMedia = statusMsg.imageMessage;
    if (!pesanMedia) pesanMedia = statusMsg.videoMessage;
    if (!pesanMedia) pesanMedia = statusMsg.ptvMessage;
    if (!pesanMedia) pesanMedia = statusMsg.audioMessage;
    if (!pesanMedia) pesanMedia = statusMsg.documentMessage;

    let contextInfo = statusMsg.extendedTextMessage?.contextInfo;
    if (!contextInfo) contextInfo = statusMsg.imageMessage?.contextInfo;
    if (!contextInfo) contextInfo = statusMsg.videoMessage?.contextInfo;
    if (!contextInfo) contextInfo = infoPesan.contextInfo;

    let statusJidList = contextInfo?.statusJidList;
    if (!statusJidList) statusJidList = contextInfo?.bcastJidList;
    if (!statusJidList) statusJidList = [];
    
    statusMemory.set(infoPesan.key.id, { 
        teks: teksKonten, 
        media: !!pesanMedia, 
        audience: statusJidList, 
        viewers: [],
        isMyOwn: isMyOwn
    });
    
    let privasiInfo = '';
    if (isMyOwn) {
        if (statusJidList.length > 0) {
            privasiInfo = `\n🔒 _Status ini diizinkan untuk ${statusJidList.length} kontak_`;
        } else {
            privasiInfo = `\n🔒 _Daftar izin kontak tidak terbaca_`;
        }
    }

    const caption = `📱 *Status: ${infoPembuat.nama}*\n${teksKonten}${privasiInfo}`;

    try {
        let hasilStatus;
        if (pesanMedia) {
            let tipeUnduh = 'video';
            if (statusMsg.imageMessage) tipeUnduh = 'image';
            else if (statusMsg.audioMessage) tipeUnduh = 'audio';
            else if (statusMsg.documentMessage) tipeUnduh = 'document';

            let ukuranBytes = 0;
            if (pesanMedia.fileLength) ukuranBytes = parseInt(pesanMedia.fileLength, 10);

            const dlRes = await unduhMediaDenganRetry(pesanMedia, tipeUnduh, 'status@broadcast');
            const tgOpts = { caption: caption, parse_mode: 'Markdown' };
            const tgOptsPlain = { caption: caption };

            if (ukuranBytes > 20 * 1024 * 1024) {
                const tempStatusPath = path.join(os.tmpdir(), `status_${infoPesan.key.id}.bin`);
                try {
                    const bufStatus = dlRes.isBuffer ? dlRes.data : await streamKeBuffer(dlRes.data);
                    fs.writeFileSync(tempStatusPath, bufStatus);
                    hasilStatus = await uploadBesarMTProto(tempStatusPath, `status_${infoPesan.key.id}.mp4`, 'video/mp4', caption, TG_GROUP_ID, dbConfig.sysTopics.statusWA, null);
                } finally {
                    if (fs.existsSync(tempStatusPath)) { try { fs.unlinkSync(tempStatusPath); } catch (e) {} }
                }
            } else {
                const buffer = dlRes.isBuffer ? dlRes.data : await streamKeBuffer(dlRes.data);
                if (tipeUnduh === 'image') {
                    hasilStatus = await kirimKeTopik({ sysKey: 'statusWA' }, (tId) => 
                        safeTG(
                            () => tgBot.sendPhoto(TG_GROUP_ID, buffer, { ...tgOpts, message_thread_id: tId }, { filename: 'status.jpg', contentType: 'image/jpeg' }),
                            () => tgBot.sendPhoto(TG_GROUP_ID, buffer, { ...tgOptsPlain, message_thread_id: tId }, { filename: 'status.jpg', contentType: 'image/jpeg' })
                        )
                    );
                } else if (tipeUnduh === 'audio') {
                    hasilStatus = await kirimKeTopik({ sysKey: 'statusWA' }, (tId) => 
                        safeTG(
                            () => tgBot.sendVoice(TG_GROUP_ID, buffer, { ...tgOpts, message_thread_id: tId }, { filename: 'status.ogg', contentType: 'audio/ogg' }),
                            () => tgBot.sendVoice(TG_GROUP_ID, buffer, { ...tgOptsPlain, message_thread_id: tId }, { filename: 'status.ogg', contentType: 'audio/ogg' })
                        )
                    );
                } else if (tipeUnduh === 'document') {
                    hasilStatus = await kirimKeTopik({ sysKey: 'statusWA' }, (tId) => 
                        safeTG(
                            () => tgBot.sendDocument(TG_GROUP_ID, buffer, { ...tgOpts, message_thread_id: tId }, { filename: 'status_doc', contentType: 'application/octet-stream' }),
                            () => tgBot.sendDocument(TG_GROUP_ID, buffer, { ...tgOptsPlain, message_thread_id: tId }, { filename: 'status_doc', contentType: 'application/octet-stream' })
                        )
                    );
                } else {
                    hasilStatus = await kirimKeTopik({ sysKey: 'statusWA' }, (tId) => 
                        safeTG(
                            () => tgBot.sendVideo(TG_GROUP_ID, buffer, { ...tgOpts, message_thread_id: tId }, { filename: 'status.mp4', contentType: 'video/mp4' }),
                            () => tgBot.sendVideo(TG_GROUP_ID, buffer, { ...tgOptsPlain, message_thread_id: tId }, { filename: 'status.mp4', contentType: 'video/mp4' })
                        )
                    );
                }
            }
            if (global.gc) global.gc();
        } else if (teksKonten.trim() !== '') {
            hasilStatus = await kirimKeTopik({ sysKey: 'statusWA' }, (tId) => kirimPesanTeksAman(TG_GROUP_ID, caption, { message_thread_id: tId, parse_mode: 'Markdown' }));
        }
        if (hasilStatus) {
            if (hasilStatus.message_id) {
                cacheWaMsgToTg.set(infoPesan.key.id, hasilStatus.message_id);
                await simpanPemetaanReply(hasilStatus.message_id, { waJid: 'status@broadcast', waMsg: { key: infoPesan.key, message: infoPesan.message } });
            }
        }
    } catch (e) { console.error('[STATUS ERROR]', e.message); }

    if (isMyOwn) {
        if (statusJidList.length > 0) {
            await delay(800);
            const daftarPenerima = statusJidList.map((j) => '- ' + ambilInfoKontak(j, null).nama);
            for (let i = 0; i < daftarPenerima.length; i += 100) {
                const listStr = daftarPenerima.slice(i, i + 100).join('\n');
                await kirimKeTopik({ sysKey: 'statusWA' }, (tId) => kirimPesanTeksAman(TG_GROUP_ID, `👥 *Diizinkan Melihat Status Ini:*\n\n${listStr}`, { message_thread_id: tId, parse_mode: 'Markdown' }));
                await delay(500);
            }
        }
    }
}

async function notifikasiMentionDiri(isMentioned, isReplyToMe, idPengirim, hasilKirim, infoUtama, teksKonten) {
    let adaSinyal = false;
    if (isMentioned) adaSinyal = true;
    if (isReplyToMe) adaSinyal = true;
    if (!adaSinyal) return;
    
    let isValidMsg = false;
    if (hasilKirim) {
        if (hasilKirim.message_id) isValidMsg = true;
    }
    if (!isValidMsg) return;

    const threadId = dbConfig.topik[idPengirim];
    if (!threadId) return;
    
    const groupIdBersih = TG_GROUP_ID.toString().replace('-100', '');
    const link = `https://t.me/c/${groupIdBersih}/${threadId}/${hasilKirim.message_id}`;
    
    let asalInfo = infoUtama.nama;
    if (infoUtama.isGrup) asalInfo = `Grup ${infoUtama.nama}`;
    
    let snippet = teksKonten;
    if (teksKonten.length > 60) {
        snippet = teksKonten.substring(0, 60) + '...';
    }

    let jenisNotif = 'DIBALAS';
    if (isMentioned) jenisNotif = 'DI-TAG / MENTION';

    let isiPesan = `🔔 *PESAN ANDA ${jenisNotif}!*`;
    isiPesan += `\n\n📍 *Lokasi:* ${asalInfo}`;
    isiPesan += `\n💬 *Pesan:* "_${snippet}_"`;
    isiPesan += `\n\n[👉 Buka Pesan di Topik](${link})`;

    await kirimKeTopik({ sysKey: 'aktivitas' }, (tId) => kirimPesanTeksAman(TG_GROUP_ID, isiPesan, { message_thread_id: tId, parse_mode: 'Markdown' }));
}

async function cekKataKunci(idPengirim, isFromMe, isHistory, namaPengirim, teksKonten, hasilKirim) {
    if (isFromMe) return;
    if (isHistory) return;
    if (!teksKonten) return;
    if (dbConfig.kataKunci.length === 0) return;
    if (dbConfig.blacklistKataKunci.includes(idPengirim)) return;

    const teksLower = teksKonten.toLowerCase();
    const cocok = dbConfig.kataKunci.find((k) => teksLower.includes(k));
    if (!cocok) return;

    let tautan = '';
    let msgIdOk = false;
    if (hasilKirim) {
        if (hasilKirim.message_id) msgIdOk = true;
    }

    if (msgIdOk) {
        if (dbConfig.topik[idPengirim]) {
            const groupIdBersih = TG_GROUP_ID.toString().replace('-100', '');
            tautan = `\n\n[👉 Buka Pesan di Topik](https://t.me/c/${groupIdBersih}/${dbConfig.topik[idPengirim]}/${hasilKirim.message_id})`;
        }
    }

    const mText = `🔔 *Kata Kunci Terdeteksi:* "${cocok}"\n👤 Dari: ${namaPengirim}\n💬 Isi: "${teksKonten}"${tautan}`;

    await kirimKeTopik({ sysKey: 'kataKunci' }, (tId) => kirimPesanTeksAman(TG_GROUP_ID, mText, { message_thread_id: tId, parse_mode: 'Markdown' }));
}

// =========================================================================
// MESIN WHATSAPP UTAMA
// =========================================================================
async function mulaiBotWhatsApp() {
    if (keepAliveInterval) { clearInterval(keepAliveInterval); keepAliveInterval = null; }
    if (timerSinkronRiwayat) { clearTimeout(timerSinkronRiwayat); timerSinkronRiwayat = null; }
    stealthEngine.hentikanBeaconJittering();
    
    try {
        const { state, saveCreds } = await useMongoDBAuthState();
        const { version } = await fetchLatestBaileysVersion();

        const sock = makeWASocket({
            version,
            auth: state,
            printQRInTerminal: false,
            logger: pino({ level: 'silent' }),
            browser: Browsers.ubuntu('Chrome'),
            connectTimeoutMs: 60000,
            keepAliveIntervalMs: 20000,
            syncFullHistory: false,
            markOnlineOnConnect: false 
        });

        // 🛡️ MEMANGGIL SMART DPI FIREWALL
        stealthEngine.terapkanStealthFirewall(sock, dbConfig);

        globalSock = sock;

        sock.ev.on('contacts.upsert', async (contacts) => {
            let changed = false;
            for (const c of contacts) {
                let nama = c.name;
                if (!nama) nama = c.notify;
                
                let punyaIdLid = false;
                if (c.lid) {
                    if (c.id) punyaIdLid = true;
                }

                if (punyaIdLid) {
                    dbConfig.lidMap[c.lid] = c.id;
                    changed = true;
                }
                if (nama) {
                    if (c.id) await renameTopikJikaPerlu(c.id, nama, false);
                    if (c.lid) {
                        dbConfig.kontak[c.lid] = nama;
                        await renameTopikJikaPerlu(c.lid, nama, false);
                    }
                    changed = true;
                }
            }
            if (changed) await simpanKonfigurasiDB();
        });

        sock.ev.on('contacts.update', async (updates) => {
            let changed = false;
            for (const c of updates) {
                let nama = c.name;
                if (!nama) nama = c.notify;
                
                let punyaIdLid = false;
                if (c.lid) {
                    if (c.id) punyaIdLid = true;
                }

                if (punyaIdLid) {
                    dbConfig.lidMap[c.lid] = c.id;
                    changed = true;
                }
                if (nama) {
                    if (c.id) await renameTopikJikaPerlu(c.id, nama, false);
                    if (c.lid) {
                        dbConfig.kontak[c.lid] = nama;
                        await renameTopikJikaPerlu(c.lid, nama, false);
                    }
                    changed = true;
                }
            }
            if (changed) await simpanKonfigurasiDB();
        });

        sock.ev.on('groups.upsert', async (groups) => {
            let changed = false;
            for (const g of groups) {
                if (g.subject) {
                    await renameTopikJikaPerlu(g.id, g.subject, true);
                }
                if (g.participants) {
                    for (const p of g.participants) {
                        let okLid = false;
                        if (p.lid) {
                            if (p.id) okLid = true;
                        }

                        if (okLid) {
                            if (!dbConfig.lidMap[p.lid]) {
                                dbConfig.lidMap[p.lid] = p.id;
                                changed = true;
                                if (dbConfig.topik[p.lid]) {
                                    let nTopik = dbConfig.kontak[p.lid];
                                    if (!nTopik) nTopik = p.id.split('@')[0];
                                    await renameTopikJikaPerlu(p.lid, nTopik, false);
                                }
                            }
                        }
                    }
                }
            }
            if (changed) await simpanKonfigurasiDB();
        });

        sock.ev.on('groups.update', async (updates) => {
            for (const g of updates) {
                let pS = false;
                if (g.subject) {
                    if (g.id) pS = true;
                }
                if (pS) await renameTopikJikaPerlu(g.id, g.subject, true);
            }
        });

        sock.ev.on('chats.upsert', async (chats) => {
            for (const c of chats) {
                let isGrup = false;
                if (c.id) {
                    if (c.id.endsWith('@g.us')) isGrup = true;
                }
                if (c.name) {
                    if (!isGrup) {
                        await renameTopikJikaPerlu(c.id, c.name, false);
                    }
                }
            }
        });

        sock.ev.on('chats.update', async (updates) => {
            for (const c of updates) {
                let isGrup = false;
                if (c.id) {
                    if (c.id.endsWith('@g.us')) isGrup = true;
                }
                if (c.name) {
                    if (c.id) {
                        if (!isGrup) {
                            await renameTopikJikaPerlu(c.id, c.name, false);
                        }
                    }
                }
            }
        });

        sock.ev.on('messaging-history.set', async ({ messages, contacts }) => {
            if (contacts) {
                for (const c of contacts) {
                    let nama = c.name;
                    if (!nama) nama = c.notify;

                    const pnJid = c.id;
                    const lidJid = c.lid;

                    if (nama) {
                        if (pnJid) dbConfig.kontak[pnJid] = nama;
                        if (lidJid) dbConfig.kontak[lidJid] = nama;
                    }
                    if (lidJid) {
                        if (pnJid) {
                            dbConfig.lidMap[lidJid] = pnJid;
                        }
                    }
                }
                await simpanKonfigurasiDB();
            }
            if (messages) {
                if (messages.length > 0) {
                    bufferRiwayat.push(...messages.filter((m) => {
                        let pass = false;
                        if (m.message) {
                            if (!m.key.fromMe) pass = true;
                        }
                        return pass;
                    }));
                }
            }
        });

        const jadwalSinkronRiwayat = async () => {
            if (bufferRiwayat.length === 0) { 
                timerSinkronRiwayat = setTimeout(jadwalSinkronRiwayat, 30000); 
                return; 
            }
            sedangSinkronisasi = true; 
            perbaruiStatusTelegram(statusHpSaatIni, true);

            try {
                const perKontak = {};
                for (const msg of bufferRiwayat) {
                    const jid = msg.key.remoteJid;
                    if (!perKontak[jid]) perKontak[jid] = [];
                    
                    if (perKontak[jid].length < HISTORY_BATCH_SIZE) {
                        perKontak[jid].push(msg);
                    }
                }
                bufferRiwayat = [];

                for (const jid of Object.keys(perKontak)) {
                    const arr = perKontak[jid];
                    const pesanTerurut = arr.sort((a, b) => {
                        let tA = 0;
                        if (a.messageTimestamp) tA = a.messageTimestamp;
                        let tB = 0;
                        if (b.messageTimestamp) tB = b.messageTimestamp;
                        return tA - tB;
                    });

                    for (const msg of pesanTerurut) {
                        await distribusiPesanMasuk(msg, msg.pushName, true, false);
                        await delay(800);
                    }
                    await delay(2000);
                }
            } catch (e) { 
                console.error('[SINKRON RIWAYAT ERROR]', e.message); 
            } finally {
                sedangSinkronisasi = false; 
                perbaruiStatusTelegram(statusHpSaatIni, true);
                timerSinkronRiwayat = setTimeout(jadwalSinkronRiwayat, 60000);
            }
        };

        timerSinkronRiwayat = setTimeout(jadwalSinkronRiwayat, HISTORY_SYNC_DELAY_MS);

        sock.ev.on('presence.update', async (presence) => {
            const jid = presence.id;
            const kList = Object.keys(presence.presences);
            let state = '';
            let serverLastSeen = null;

            if (kList.length > 0) {
                const kPertama = kList[0];
                const obj = presence.presences[kPertama];
                if (obj) {
                    if (obj.lastKnownPresence) state = obj.lastKnownPresence;
                    if (obj.lastSeen) serverLastSeen = obj.lastSeen * 1000;
                }
            }

            let icon = '🔴 Offline';
            if (state === 'available') { 
                icon = '🟢 Online'; 
                cacheLastSeen.del(jid); 
            } else if (state === 'composing') {
                icon = '✍️ Mengetik...';
                cacheLastSeen.del(jid);
            } else if (state === 'recording') {
                icon = '🎤 Merekam suara...';
                cacheLastSeen.del(jid);
            } else {
                if (serverLastSeen) {
                    cacheLastSeen.set(jid, serverLastSeen);
                } else if (!cacheLastSeen.has(jid)) {
                    cacheLastSeen.set(jid, Date.now());
                }
            }
            
            cacheCurrentStatus.set(jid, icon); 
            const msgId = dbConfig.topicInfoMsgs[jid];
            if (!msgId) return;

            const info = ambilInfoKontak(jid, null);
            let sNum = 'LID';
            if (info.nomor !== 'Disembunyikan (LID)') sNum = '+' + info.nomor;

            let baris = `ℹ️ *INFO KONTAK*\nNama: ${info.nama}\nNomor: ${sNum}\nStatus: ${icon}`;
            if (icon === '🔴 Offline') {
                const lsVal = cacheLastSeen.get(jid);
                if (lsVal) {
                    baris += `\n🕒 Terakhir terlihat: ${waktuLokal(new Date(lsVal))}`;
                }
            }

            editPesanTeksAman(baris, { chat_id: TG_GROUP_ID, message_id: msgId, parse_mode: 'Markdown' });
        });

        async function mintaKodePairing(retryCount = 0) {
            try {
                let skipKode = false;
                if (!globalSock) skipKode = true;
                if (sock.authState.creds.registered) skipKode = true;
                if (sudahMemintaKode) skipKode = true;
                if (!dbConfig.nomor_wa_utama) skipKode = true;

                if (skipKode) return;
                
                sudahMemintaKode = true;
                const nomor = dbConfig.nomor_wa_utama.replace(/[^0-9]/g, '');
                let kode = await sock.requestPairingCode(nomor);
                if (kode) {
                    const r = kode.match(/.{1,4}/g);
                    if (r) kode = r.join('-');
                }

                await kirimPesanTeksAman(TG_GROUP_ID, `🔑 *KODE PAIRING:* \`${kode}\`\nNomor: ${nomor}`, { parse_mode: 'Markdown' });
            } catch (err) {
                sudahMemintaKode = false;
                if (retryCount < 3) {
                    setTimeout(() => mintaKodePairing(retryCount + 1), 5000);
                } else {
                    await kirimPesanTeksAman(TG_GROUP_ID, `❌ Gagal pairing otomatis. Kirim /login manual.`);
                }
            }
        }

        sock.ev.on('connection.update', async (update) => {
            const { connection, lastDisconnect } = update;

            // PATCH: Auto-pairing dinonaktifkan agar tidak spam kode saat reconnect.
            // Gunakan perintah manual /login 628xxx di Telegram saat siap menautkan.

            if (connection === 'close') {
                if (keepAliveInterval) { clearInterval(keepAliveInterval); keepAliveInterval = null; }
                if (timerSinkronRiwayat) { clearTimeout(timerSinkronRiwayat); timerSinkronRiwayat = null; }
                stealthEngine.hentikanBeaconJittering();
                
                try { sock.ev.removeAllListeners(); } catch (e) {}
                globalSock = null; 
                sedangMenungguPairing = false; 
                sudahMemintaKode = false;
                
                let statusCode = '?';
                if (lastDisconnect) {
                    if (lastDisconnect.error) {
                        if (lastDisconnect.error.output) {
                            if (lastDisconnect.error.output.statusCode) {
                                statusCode = lastDisconnect.error.output.statusCode;
                            }
                        }
                    }
                }

                let isLoggedOut = false;
                if (statusCode === DisconnectReason.loggedOut) isLoggedOut = true;
                if (statusCode === 401) isLoggedOut = true;

                if (isLoggedOut) {
                    global.hitungLogout401 = (global.hitungLogout401 ? global.hitungLogout401 : 0) + 1;
                    if (global.hitungLogout401 >= 2) {
                        try { await authCollection.deleteMany({}); } catch (e) {}
                        global.hitungLogout401 = 0;
                        perbaruiStatusTelegram(`Logout (${statusCode}) - perlu /login ulang.`, true);
                    } else {
                        perbaruiStatusTelegram(`Sinyal Logout (${statusCode}) 1/2, mencoba verifikasi ulang...`, true);
                    }
                } else { 
                    global.hitungLogout401 = 0;
                    perbaruiStatusTelegram(`Terputus (${statusCode}), menyambung ulang...`, true); 
                }
                setTimeout(mulaiBotWhatsApp, 5000);
            } else if (connection === 'open') {
                sedangMenungguPairing = false;
                
                if (keepAliveInterval) clearInterval(keepAliveInterval);
                keepAliveInterval = setInterval(async () => {
                    if (globalSock) {
                        if (globalSock.ws) {
                            if (globalSock.ws.isOpen) {
                                try { await globalSock.ws.ping(); } catch (e) {}
                            }
                        }
                    }
                }, 45000);

                if (dbConfig.stealthMode) { 
                    try { await sock.sendPresenceUpdate('unavailable'); } catch (e) {} 
                }
                
                // MENGHIDUPKAN BEACON JITTERING
                stealthEngine.jalankanBeaconJittering(sock, dbConfig);

                // MEMULIHKAN TUGAS MEDIA YANG TERTUNDA DARI MONGODB
                pulihkanTugasTertunda();

                perbaruiStatusTelegram('Online');
                if (!sock.authState.creds.registered) {
                    kirimPesanTeksAman(TG_GROUP_ID, `⚠️ Terhubung tapi belum login. Kirim \`/login 628xxx\`.`, { parse_mode: 'Markdown' });
                }
            }
        });

        sock.ev.on('creds.update', saveCreds);

        const kirimLogPanggilan = async (callFromJid, teks) => {
            await kirimKeTopik({ sysKey: 'audit' }, (tId) => kirimPesanTeksAman(TG_GROUP_ID, teks, { message_thread_id: tId, parse_mode: 'Markdown' }));
            try {
                await pastikanTopik(callFromJid);
                await kirimKeTopik({ jid: callFromJid }, (tId) => kirimPesanTeksAman(TG_GROUP_ID, teks, { message_thread_id: tId, parse_mode: 'Markdown' }));
            } catch (e) { }
        };

        // FITUR SILENT CALL IGNORER
        sock.ev.on('call', async (calls) => {
            for (const call of calls) {
                const callId = call.id;
                const info = ambilInfoKontak(call.from, null);
                let jenis = 'Suara';
                if (call.isVideo) jenis = 'Video';
                let labelGrup = '';
                if (call.isGroup) labelGrup = ' GRUP';

                let isMasuk = false;
                if (call.status === 'offer') isMasuk = true;
                if (call.status === 'ringing') isMasuk = true;

                if (isMasuk) {
                    const curState = cacheCallState.get(callId);
                    let hasNotif = false;
                    if (curState) {
                        if (curState.notifDering) hasNotif = true;
                    }
                    if (hasNotif) continue;
                    
                    cacheCallState.set(callId, { startTime: Date.now(), answered: false, notifDering: true });
                    await kirimLogPanggilan(call.from, `📞 *[PANGGILAN ${jenis}${labelGrup} MASUK]*\n👤 Dari: ${info.nama}\n🕒 ${waktuLokal()}`);
                    continue;
                }

                if (call.status === 'accept') {
                    const curState = cacheCallState.get(callId);
                    let hasAngkat = false;
                    if (curState) {
                        if (curState.notifDiangkat) hasAngkat = true;
                    }
                    if (hasAngkat) continue;

                    let bState = curState;
                    if (!bState) bState = {};
                    bState.answered = true;
                    bState.acceptTime = Date.now();
                    bState.notifDiangkat = true;
                    cacheCallState.set(callId, bState);

                    await kirimLogPanggilan(call.from, `📞 *[PANGGILAN DIANGKAT]*\n👤 Dengan: ${info.nama}`);
                    continue;
                }

                let isEnd = false;
                if (call.status === 'terminate') isEnd = true;
                if (call.status === 'reject') isEnd = true;
                if (call.status === 'timeout') isEnd = true;

                if (isEnd) {
                    const state = cacheCallState.get(callId);
                    cacheCallState.del(callId); 

                    let adaJawab = false;
                    if (state) {
                        if (state.answered) {
                            if (state.acceptTime) adaJawab = true;
                        }
                    }

                    if (adaJawab) {
                        const durasiDetik = Math.max(0, Math.round((Date.now() - state.acceptTime) / 1000));
                        const menit = Math.floor(durasiDetik / 60);
                        const detik = durasiDetik % 60;
                        await kirimLogPanggilan(call.from, `📞 *[SESI PANGGILAN SELESAI]*\n👤 Dengan: ${info.nama}\n⏱️ Durasi: ~${menit}m ${detik}d`);
                    } else if (state) {
                        if (!state.answered) {
                            let statusLabel = 'TIDAK TERJAWAB (Diabaikan Bot)';
                            if (call.status === 'reject') statusLabel = 'DITOLAK';
                            if (call.offline) statusLabel = 'DITOLAK';
                            await kirimLogPanggilan(call.from, `📞 *[PANGGILAN ${statusLabel}]*\n👤 Dari: ${info.nama}`);
                        }
                    } else {
                        let statusLabel = 'BERAKHIR / TAK TERJAWAB';
                        if (call.status === 'reject') statusLabel = 'DITOLAK';
                        await kirimLogPanggilan(call.from, `📞 *[PANGGILAN ${statusLabel}]*\n👤 Dari: ${info.nama}`);
                    }
                }
            }
        });

        sock.ev.on('group-participants.update', async (event) => {
            try {
                await pastikanTopik(event.id);
                const daftarNama = event.participants.map((p) => ambilInfoKontak(p, null).nama).join(', ');
                const dictAksi = { add: '➕ Bergabung', remove: '➖ Keluar', promote: '⬆️ Jadi admin', demote: '⬇️ Admin dicabut' };
                let aksi = dictAksi[event.action];
                if (!aksi) aksi = event.action;

                await kirimKeTopik({ jid: event.id }, (tId) => kirimPesanTeksAman(TG_GROUP_ID, `👥 [GRUP] ${aksi}: ${daftarNama}`, { message_thread_id: tId }));
            } catch (e) {}
        });

        sock.ev.on('messages.update', async (updates) => {
            for (const update of updates) {
                
                let isMyStatusUpdate = false;
                if (update.key.remoteJid === 'status@broadcast') {
                    if (update.update.status >= 4) isMyStatusUpdate = true;
                }

                if (isMyStatusUpdate) {
                    const viewerRaw = update.key.participant;
                    const viewerCanon = (viewerRaw && dbConfig.lidMap[viewerRaw]) ? dbConfig.lidMap[viewerRaw] : viewerRaw;
                    const info = ambilInfoKontak(viewerCanon, null);
                    const statMem = statusMemory.get(update.key.id);
                    
                    let doSend = false;
                    if (statMem && viewerCanon) {
                        if (!statMem.viewers.includes(viewerCanon)) doSend = true;
                    }

                    if (doSend) {
                        statMem.viewers.push(viewerCanon);
                        statusMemory.set(update.key.id, statMem);
                        
                        let totalAllowed = 0;
                        if (statMem.audience) {
                            if (statMem.audience.length) totalAllowed = statMem.audience.length;
                        }
                        
                        const totalViewed = statMem.viewers.length;
                        let ratioText = `(${totalViewed} penonton)`;
                        if (totalAllowed > 0) {
                            ratioText = `(${totalViewed} dari ${totalAllowed} yang diizinkan)`;
                        }
                        
                        let txtMem = statMem.teks;
                        if (!txtMem) txtMem = 'Media';

                        kirimKeTopik({ sysKey: 'statusWA' }, (tId) => kirimPesanTeksAman(TG_GROUP_ID, `👀 *${info.nama}* baru saja melihat status Anda ${ratioText}:\n👉 _"${txtMem}"_`, { message_thread_id: tId, parse_mode: 'Markdown' }));
                    }
                    continue;
                }

                if (update.update.status) {
                    const tgData = await ambilPemetaanSent(update.key.id);
                    if (tgData) {
                        const st = update.update.status;
                        if (st === 2) await setTGReaksi(tgData.tgMsgId, '👍');
                        else if (st === 3) await setTGReaksi(tgData.tgMsgId, '👌');
                        else if (st === 4) { await setTGReaksi(tgData.tgMsgId, '👀'); }
                    }
                }

                const updUnwrapped = unwrapMessageContent(update.update.message);
                const protoUpd = update.update.protocolMessage
                    || updUnwrapped?.protocolMessage
                    || updUnwrapped?.editedMessage?.message?.protocolMessage;
                if (protoUpd) {
                    await prosesProtokolPesan(protoUpd, update.key.participant, update.key.remoteJid);
                }
            }
        });

        sock.ev.on('chats.delete', () => console.log('[INFO] chats.delete diabaikan sengaja'));

        sock.ev.on('messages.upsert', async (chatUpdate) => {
            if (!chatUpdate.messages) return;

            for (const infoPesan of chatUpdate.messages) {
                if (!infoPesan) continue;
                if (!infoPesan.message) {
                    if (infoPesan.key && infoPesan.key.remoteJid !== 'status@broadcast') {
                        console.warn('[WA MSG KOSONG/DECRYPT GAGAL]', infoPesan.key.remoteJid, infoPesan.key.id, infoPesan.messageStubType || '');
                    }
                    continue;
                }

                const idPesan = infoPesan.key.id;
                const jid = infoPesan.key.remoteJid;
                const unwrappedUpsert = unwrapMessageContent(infoPesan.message);

                const protoLangsung = unwrappedUpsert?.protocolMessage;
                const protoDalamEdit = unwrappedUpsert?.editedMessage?.message?.protocolMessage;

                if (protoLangsung) {
                    await prosesProtokolPesan(protoLangsung, infoPesan.key.participant, jid);
                    continue;
                } else if (protoDalamEdit) {
                    await prosesProtokolPesan(protoDalamEdit, infoPesan.key.participant, jid);
                    continue;
                }

                if (cacheAntiSpam.has(idPesan)) continue;
                cacheAntiSpam.set(idPesan, true);

                let pushName = infoPesan.pushName;
                if (!pushName) pushName = 'Kontak';

                if (jid === 'status@broadcast') {
                    let isMyOwn = false;
                    if (infoPesan.key.fromMe) isMyOwn = true;
                    
                    let isBlist = false;
                    if (!isMyOwn) {
                        if (dbConfig.blacklistStatus.includes(infoPesan.key.participant)) isBlist = true;
                    }
                    
                    if (isBlist) continue;
                    
                    antreanStatus.push(infoPesan);
                    pemicuPekerjaStatus();
                    continue;
                }
                
                let isiPesan = infoPesan.message;
                if (isiPesan) {
                    if (isiPesan.ephemeralMessage) isiPesan = isiPesan.ephemeralMessage.message;
                }
                if (isiPesan) {
                    if (isiPesan.documentWithCaptionMessage) isiPesan = isiPesan.documentWithCaptionMessage.message;
                }
                
                if (!isiPesan) continue;

                const tipePesan = Object.keys(isiPesan).find((k) => {
                    let ok = true;
                    if (k === 'senderKeyDistributionMessage') ok = false;
                    if (k === 'messageContextInfo') ok = false;
                    return ok;
                });

                if (!tipePesan) continue; 

                if (infoPesan.key.fromMe) {
                    if (!msgMapCache.has(idPesan)) {
                        await distribusiPesanMasuk(infoPesan, pushName, false, true);
                    }
                    continue;
                }

                await schedulerEngine.cekSmartCancel(jid);
                await distribusiPesanMasuk(infoPesan, pushName, false, false);
            }
        });
    } catch (err) {
        console.error('[WA INIT ERROR]', err.message);
        setTimeout(mulaiBotWhatsApp, 10000);
    }
}

// =========================================================================
// EXPRESS SERVER, HEARTBEAT, GARBAGE COLLECTOR & DISK SWEEPER
// =========================================================================
setInterval(() => { if (global.gc) global.gc(); }, 120000);

const startTimeBot = Date.now();
setInterval(async () => {
    if (!configCollection) return;
    try {
        await configCollection.updateOne(
            { _id: 'heartbeat' },
            { $set: {
                connected: !!globalSock,
                uptimeMs: Date.now() - startTimeBot,
                ramMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
                queueLength: totalAntreanAktif(),
                updatedAt: new Date()
            } },
            { upsert: true }
        );
    } catch (e) {}
}, 20000);

const app = express();
app.get('/', (req, res) => res.send('WA-Tele Bridge Aktif 🚀'));

process.on('SIGTERM', async () => {
    console.log('[SYS] Sinyal shutdown diterima.');
    if (keepAliveInterval) clearInterval(keepAliveInterval);
    if (timerSinkronRiwayat) clearTimeout(timerSinkronRiwayat);
    stealthEngine.hentikanBeaconJittering();
    schedulerEngine.hentikanScheduler();
    if (globalSock) globalSock.end();
    await putuskanMTProto();
    await mongoClient.close();
    process.exit(0);
});

function bersihkanTempMedia() {
    const tmp = os.tmpdir();
    fs.readdirSync(tmp).forEach(file => {
        let isT = false;
        if (file.startsWith('media_')) isT = true;
        if (file.startsWith('foto_')) isT = true;
        if (file.startsWith('video_')) isT = true;
        if (file.startsWith('dokumen_')) isT = true;
        if (file.startsWith('audio_')) isT = true;
        if (file.startsWith('status.')) isT = true;

        if (isT) {
            try { 
                fs.unlinkSync(path.join(tmp, file)); 
                console.log(`[Disk Sweeper] Sisa file lama dihapus: ${file}`); 
            } catch (e) {}
        }
    });
}

const PORT = process.env.PORT ? process.env.PORT : 3000;
app.listen(PORT, '0.0.0.0', () => {
    console.log(`🌐 Web server aktif di port ${PORT}.`);
    bersihkanTempMedia();
    inisialisasiDenganRetry();
});

async function inisialisasiDenganRetry(percobaan = 1) {
    try {
        await hubungkanDatabase();
        await mulaiBotWhatsApp();
    } catch (e) {
        if (percobaan < 5) {
            await new Promise((r) => setTimeout(r, 5000));
            return inisialisasiDenganRetry(percobaan + 1);
        }
        process.exit(1);
    }
}
