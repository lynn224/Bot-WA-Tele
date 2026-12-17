// =========================================================================
// SCHEDULER ENGINE (Jadwal Sekali Jalan & Berulang + Smart Cancel Global/Personal)
// =========================================================================

let scheduledCollection = null;
let timerWorker = null;
let sedangDiproses = false;
let deps = null;

const BULAN_MAP = {
    jan: 1, januari: 1, january: 1,
    feb: 2, februari: 2, february: 2,
    mar: 3, maret: 3, march: 3,
    apr: 4, april: 4,
    mei: 5, may: 5,
    jun: 6, juni: 6, june: 6,
    jul: 7, juli: 7, july: 7,
    agu: 8, ags: 8, agustus: 8, aug: 8, august: 8,
    sep: 9, sept: 9, september: 9,
    okt: 10, oktober: 10, oct: 10, october: 10,
    nov: 11, november: 11,
    des: 12, desember: 12, dec: 12, december: 12
};

const NAMA_BULAN_ID = [
    '', 'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
    'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'
];

const HARI_MAP = {
    minggu: 0, ahad: 0, sunday: 0,
    senin: 1, monday: 1,
    selasa: 2, tuesday: 2,
    rabu: 3, wednesday: 3,
    kamis: 4, thursday: 4,
    jumat: 5, "jum'at": 5, friday: 5,
    sabtu: 6, saturday: 6
};

const NAMA_HARI_ID = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];

function getTimezoneOffsetMs(timeZone, date = new Date()) {
    const utcDate = new Date(date.toLocaleString('en-US', { timeZone: 'UTC' }));
    const tzDate = new Date(date.toLocaleString('en-US', { timeZone }));
    return tzDate.getTime() - utcDate.getTime();
}

function daysInMonth(year, month1To12) {
    return new Date(Date.UTC(year, month1To12, 0)).getUTCDate();
}

function localToUtcMs(year, month1To12, day, hour, minute, timeZone) {
    const approxUtc = Date.UTC(year, month1To12 - 1, day, hour, minute, 0, 0);
    const offsetMs = getTimezoneOffsetMs(timeZone, new Date(approxUtc));
    return approxUtc - offsetMs;
}

function formatWaktuZona(timestampMs, timeZone) {
    return new Date(timestampMs).toLocaleString('id-ID', {
        timeZone,
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit'
    });
}

function formatJamMenit(h, m) {
    return String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0');
}

function deskripsiRepeat(repeat) {
    if (!repeat || !repeat.type) return 'Sekali kirim';
    const jamStr = formatJamMenit(repeat.hour, repeat.minute);
    if (repeat.type === 'daily') {
        return `Tiap hari (${jamStr})`;
    }
    if (repeat.type === 'weekly') {
        return `Tiap hari ${NAMA_HARI_ID[repeat.dayOfWeek]} (${jamStr})`;
    }
    if (repeat.type === 'monthly') {
        return `Tiap tgl ${repeat.day} tiap bulan (${jamStr})`;
    }
    if (repeat.type === 'yearly') {
        return `Tiap tahun tgl ${repeat.day} ${NAMA_BULAN_ID[repeat.month]} (${jamStr})`;
    }
    return 'Berulang';
}

function parseJamOpsional(jamStr, defaultHour = 8, defaultMinute = 0) {
    if (!jamStr) return { hour: defaultHour, minute: defaultMinute };
    const m = jamStr.trim().match(/^(\d{1,2})[:.](\d{2})$/);
    if (!m) return null;
    const hh = parseInt(m[1], 10);
    const mm = parseInt(m[2], 10);
    if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
    return { hour: hh, minute: mm };
}

function parseTanggalBulan(str) {
    if (!str) return null;
    const clean = str.trim().replace(/^(?:tgl|tanggal)\s+/i, '');

    // Format 17/08 atau 17-08 (atau 17/08/2026)
    const mNum = clean.match(/^(\d{1,2})[\/-](\d{1,2})(?:[\/-](\d{4}))?$/);
    if (mNum) {
        const d = parseInt(mNum[1], 10);
        const mo = parseInt(mNum[2], 10);
        if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
            return { day: d, month: mo };
        }
        return null;
    }

    // Format 17 agustus atau 17 ags (atau 17 ags 2026)
    const mTxt = clean.match(/^(\d{1,2})\s+([a-z']+)(?:\s+(\d{4}))?$/i);
    if (mTxt) {
        const d = parseInt(mTxt[1], 10);
        const mo = BULAN_MAP[mTxt[2].toLowerCase()];
        if (mo && d >= 1 && d <= 31) {
            return { day: d, month: mo };
        }
    }
    return null;
}

function hitungJadwalBerikutnya(repeat, afterUtcMs, timeZone) {
    const offsetMs = getTimezoneOffsetMs(timeZone, new Date(afterUtcMs));
    const localRef = new Date(afterUtcMs + offsetMs);
    const y = localRef.getUTCFullYear();
    const m = localRef.getUTCMonth() + 1;
    const d = localRef.getUTCDate();

    if (repeat.type === 'daily') {
        let cand = localToUtcMs(y, m, d, repeat.hour, repeat.minute, timeZone);
        if (cand <= afterUtcMs) {
            cand = localToUtcMs(y, m, d + 1, repeat.hour, repeat.minute, timeZone);
        }
        return cand;
    }

    if (repeat.type === 'weekly') {
        const curDow = localRef.getUTCDay();
        const diffDays = (repeat.dayOfWeek - curDow + 7) % 7;
        let cand = localToUtcMs(y, m, d + diffDays, repeat.hour, repeat.minute, timeZone);
        if (cand <= afterUtcMs) {
            cand = localToUtcMs(y, m, d + diffDays + 7, repeat.hour, repeat.minute, timeZone);
        }
        return cand;
    }

    if (repeat.type === 'monthly') {
        const clampedNow = Math.min(repeat.day, daysInMonth(y, m));
        let cand = localToUtcMs(y, m, clampedNow, repeat.hour, repeat.minute, timeZone);
        if (cand <= afterUtcMs) {
            const nextM = m === 12 ? 1 : m + 1;
            const nextY = m === 12 ? y + 1 : y;
            const clampedNext = Math.min(repeat.day, daysInMonth(nextY, nextM));
            cand = localToUtcMs(nextY, nextM, clampedNext, repeat.hour, repeat.minute, timeZone);
        }
        return cand;
    }

    if (repeat.type === 'yearly') {
        const clampedNow = Math.min(repeat.day, daysInMonth(y, repeat.month));
        let cand = localToUtcMs(y, repeat.month, clampedNow, repeat.hour, repeat.minute, timeZone);
        if (cand <= afterUtcMs) {
            const nextY = y + 1;
            const clampedNext = Math.min(repeat.day, daysInMonth(nextY, repeat.month));
            cand = localToUtcMs(nextY, repeat.month, clampedNext, repeat.hour, repeat.minute, timeZone);
        }
        return cand;
    }

    return null;
}

function parseWaktuJadwal(inputStr, timeZone) {
    if (!inputStr) return null;
    const raw = inputStr.trim().toLowerCase();
    const nowMs = Date.now();
    const offsetMs = getTimezoneOffsetMs(timeZone, new Date(nowMs));
    const localNow = new Date(nowMs + offsetMs);
    const curY = localNow.getUTCFullYear();
    const curM = localNow.getUTCMonth() + 1;
    const curD = localNow.getUTCDate();

    // =====================================================================
    // A. JADWAL BERULANG (TIAP / SETIAP / BULANAN / TAHUNAN / HARIAN)
    // =====================================================================
    if (/^(?:tiap|setiap|bulanan|tahunan|harian)\b/.test(raw)) {
        // 1. Tiap hari [HH:MM]
        const mDaily = raw.match(/^(?:(?:tiap|setiap)\s+hari|harian)(?:\s+(\d{1,2}[:.]\d{2}))?$/);
        if (mDaily) {
            const jm = parseJamOpsional(mDaily[1], 8, 0);
            if (!jm) return null;
            const repeat = { type: 'daily', hour: jm.hour, minute: jm.minute };
            return { sendAt: hitungJadwalBerikutnya(repeat, nowMs, timeZone), repeat };
        }

        // 2. Tiap nama hari (senin..minggu) [HH:MM]
        const mWeekly = raw.match(/^(?:tiap|setiap)\s+(?:hari\s+)?([a-z']+)(?:\s+(\d{1,2}[:.]\d{2}))?$/);
        if (mWeekly && HARI_MAP[mWeekly[1]] !== undefined) {
            const jm = parseJamOpsional(mWeekly[2], 8, 0);
            if (!jm) return null;
            const repeat = { type: 'weekly', dayOfWeek: HARI_MAP[mWeekly[1]], hour: jm.hour, minute: jm.minute };
            return { sendAt: hitungJadwalBerikutnya(repeat, nowMs, timeZone), repeat };
        }

        // 3. Tiap tahun [tgl/tanggal] <DD/MM atau DD bulan> [HH:MM] atau tiap tahun [HH:MM]
        const mYearly = raw.match(/^(?:(?:tiap|setiap)\s+tahun|tahunan)(?:\s+(.+?))?(?:\s+(\d{1,2}[:.]\d{2}))?$/);
        if (mYearly) {
            const midPart = mYearly[1] ? mYearly[1].trim() : '';
            const jamPart = mYearly[2] ? mYearly[2].trim() : '';

            // Jika midPart ternyata jam (misal: "tiap tahun 08:00")
            const jamDariMid = parseJamOpsional(midPart, 8, 0);
            if (midPart && !jamPart && jamDariMid) {
                const repeat = { type: 'yearly', day: curD, month: curM, hour: jamDariMid.hour, minute: jamDariMid.minute };
                return { sendAt: hitungJadwalBerikutnya(repeat, nowMs, timeZone), repeat };
            }

            const jm = parseJamOpsional(jamPart, 8, 0);
            if (!jm) return null;

            if (!midPart) {
                const repeat = { type: 'yearly', day: curD, month: curM, hour: jm.hour, minute: jm.minute };
                return { sendAt: hitungJadwalBerikutnya(repeat, nowMs, timeZone), repeat };
            }

            const tb = parseTanggalBulan(midPart);
            if (!tb) return null;
            const repeat = { type: 'yearly', day: tb.day, month: tb.month, hour: jm.hour, minute: jm.minute };
            return { sendAt: hitungJadwalBerikutnya(repeat, nowMs, timeZone), repeat };
        }

        // 4. Tiap bulan / tiap tgl <1-31> [HH:MM]
        const mMonthly = raw.match(/^(?:(?:tiap|setiap)\s+bulan|bulanan|(?:tiap|setiap)\s+(?:tgl|tanggal))(?:\s+(?:tgl|tanggal))?(?:\s+(\d{1,2}))?(?:\s+(\d{1,2}[:.]\d{2}))?$/);
        if (mMonthly) {
            // Pastikan jika formatnya "tiap tgl", angka tanggal wajib ada
            const wajibTgl = /^(?:tiap|setiap)\s+(?:tgl|tanggal)\b/.test(raw);
            if (wajibTgl && !mMonthly[1]) return null;

            const tgl = mMonthly[1] ? parseInt(mMonthly[1], 10) : curD;
            if (tgl < 1 || tgl > 31) return null;

            const jm = parseJamOpsional(mMonthly[2], 8, 0);
            if (!jm) return null;

            const repeat = { type: 'monthly', day: tgl, hour: jm.hour, minute: jm.minute };
            return { sendAt: hitungJadwalBerikutnya(repeat, nowMs, timeZone), repeat };
        }

        return null;
    }

    // =====================================================================
    // B. JADWAL SEKALI JALAN (ONE-TIME)
    // =====================================================================

    // 1. Format relatif: 10d, 15m, 2j, 1hari, 1j30m
    const relRegex = /^(?:(\d+)\s*hari)?\s*(?:(\d+)\s*(?:j|jam|h))?\s*(?:(\d+)\s*(?:m|menit))?\s*(?:(\d+)\s*(?:d|detik|s))?$/;
    const mRel = raw.match(relRegex);
    if (mRel) {
        const hari = mRel[1] ? parseInt(mRel[1], 10) : 0;
        const jam = mRel[2] ? parseInt(mRel[2], 10) : 0;
        const menit = mRel[3] ? parseInt(mRel[3], 10) : 0;
        const detik = mRel[4] ? parseInt(mRel[4], 10) : 0;
        const totalMs = (((hari * 24 + jam) * 60 + menit) * 60 + detik) * 1000;
        if (totalMs > 0) {
            return { sendAt: nowMs + totalMs, repeat: null };
        }
    }

    // 2. Format jam hari ini: HH:MM atau HH.MM
    const mJam = raw.match(/^(\d{1,2})[:.](\d{2})$/);
    if (mJam) {
        const jm = parseJamOpsional(raw, 8, 0);
        if (jm) {
            let targetUtcMs = localToUtcMs(curY, curM, curD, jm.hour, jm.minute, timeZone);
            if (targetUtcMs <= nowMs) {
                targetUtcMs += 24 * 60 * 60 * 1000;
            }
            return { sendAt: targetUtcMs, repeat: null };
        }
    }

    // 3. Format besok [HH:MM]
    const mBesok = raw.match(/^besok(?:\s+(\d{1,2}[:.]\d{2}))?$/);
    if (mBesok) {
        const jm = parseJamOpsional(mBesok[1], 8, 0);
        if (jm) {
            return { sendAt: localToUtcMs(curY, curM, curD + 1, jm.hour, jm.minute, timeZone), repeat: null };
        }
    }

    // 4. Format ISO YYYY-MM-DD [HH:MM]
    const mIso = raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:\s+(\d{1,2}[:.]\d{2}))?$/);
    if (mIso) {
        const y = parseInt(mIso[1], 10);
        const mo = parseInt(mIso[2], 10);
        const d = parseInt(mIso[3], 10);
        const jm = parseJamOpsional(mIso[4], 8, 0);
        if (jm && mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
            return { sendAt: localToUtcMs(y, mo, d, jm.hour, jm.minute, timeZone), repeat: null };
        }
    }

    // 5. Format Indonesia DD/MM/YYYY [HH:MM] atau DD/MM [HH:MM]
    const mIndo = raw.match(/^(?:(?:tgl|tanggal)\s+)?(\d{1,2})[\/-](\d{1,2})(?:[\/-](\d{4}))?(?:\s+(\d{1,2}[:.]\d{2}))?$/);
    if (mIndo) {
        const d = parseInt(mIndo[1], 10);
        const mo = parseInt(mIndo[2], 10);
        const jm = parseJamOpsional(mIndo[4], 8, 0);
        if (jm && mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
            if (mIndo[3]) {
                const y = parseInt(mIndo[3], 10);
                return { sendAt: localToUtcMs(y, mo, d, jm.hour, jm.minute, timeZone), repeat: null };
            }
            let cand = localToUtcMs(curY, mo, d, jm.hour, jm.minute, timeZone);
            if (cand <= nowMs) {
                cand = localToUtcMs(curY + 1, mo, d, jm.hour, jm.minute, timeZone);
            }
            return { sendAt: cand, repeat: null };
        }
    }

    // 6. Format Nama Bulan: 20 des [2026] [HH:MM]
    const mNamaBln = raw.match(/^(?:(?:tgl|tanggal)\s+)?(\d{1,2})\s+([a-z']+)(?:\s+(\d{4}))?(?:\s+(\d{1,2}[:.]\d{2}))?$/);
    if (mNamaBln && BULAN_MAP[mNamaBln[2]]) {
        const d = parseInt(mNamaBln[1], 10);
        const mo = BULAN_MAP[mNamaBln[2]];
        const jm = parseJamOpsional(mNamaBln[4], 8, 0);
        if (jm && d >= 1 && d <= 31) {
            if (mNamaBln[3]) {
                const y = parseInt(mNamaBln[3], 10);
                return { sendAt: localToUtcMs(y, mo, d, jm.hour, jm.minute, timeZone), repeat: null };
            }
            let cand = localToUtcMs(curY, mo, d, jm.hour, jm.minute, timeZone);
            if (cand <= nowMs) {
                cand = localToUtcMs(curY + 1, mo, d, jm.hour, jm.minute, timeZone);
            }
            return { sendAt: cand, repeat: null };
        }
    }

    return null;
}

function ekstrakArgumenWaktuDanTeks(sisaTeks, timeZone) {
    const trimmed = sisaTeks.trim();
    const parts = trimmed.split(/\s+/);
    if (parts.length < 2) return null;

    // Uji potongan token dari terpanjang (maks 6 token) ke terpendek (1 token)
    const maxToken = Math.min(6, parts.length - 1);
    for (let len = maxToken; len >= 1; len--) {
        const kandidatWaktu = parts.slice(0, len).join(' ');
        const hasil = parseWaktuJadwal(kandidatWaktu, timeZone);
        if (hasil && hasil.sendAt) {
            const sisaPesan = parts.slice(len).join(' ').trim();
            if (sisaPesan) {
                return {
                    sendAt: hasil.sendAt,
                    repeat: hasil.repeat || null,
                    pesan: sisaPesan
                };
            }
        }
    }

    return null;
}

function getCanonicalJid(jid) {
    if (!jid) return jid;
    if (deps && deps.dbConfig && deps.dbConfig.lidMap && deps.dbConfig.lidMap[jid]) {
        return deps.dbConfig.lidMap[jid];
    }
    return jid;
}

function getStatusSmartCancel(jid) {
    const cfg = (deps && deps.dbConfig) ? deps.dbConfig : {};
    const globalAktif = cfg.smartCancelGlobal !== false;
    const personalMap = cfg.smartCancelPersonal ? cfg.smartCancelPersonal : {};

    if (jid) {
        const canon = getCanonicalJid(jid);
        if (typeof personalMap[canon] === 'boolean') {
            return { aktif: personalMap[canon], sumber: 'Personal' };
        }
        if (typeof personalMap[jid] === 'boolean') {
            return { aktif: personalMap[jid], sumber: 'Personal' };
        }
    }
    return { aktif: globalAktif, sumber: 'Global' };
}

async function inisialisasiScheduler(db, dependencies) {
    deps = dependencies;
    scheduledCollection = db.collection('scheduled_messages');
    await scheduledCollection.createIndex({ sendAt: 1 }).catch(() => {});
    await scheduledCollection.createIndex({ targetJid: 1 }).catch(() => {});

    if (timerWorker) clearInterval(timerWorker);
    timerWorker = setInterval(prosesAntreanJadwal, 5000);
    console.log('[SCHEDULER] Mesin penjadwalan pesan aktif (interval 5 detik).');
}

function hentikanScheduler() {
    if (timerWorker) {
        clearInterval(timerWorker);
        timerWorker = null;
    }
}

async function prosesAntreanJadwal() {
    if (sedangDiproses) return;
    if (!scheduledCollection) return;
    if (!deps) return;

    const sock = deps.getSock();
    if (!sock) return;

    sedangDiproses = true;
    try {
        const sekarang = Date.now();
        const timeZone = deps.getZonaWaktu();
        const jatuhTempo = await scheduledCollection.find({ sendAt: { $lte: sekarang } }).sort({ sendAt: 1 }).toArray();

        for (const item of jatuhTempo) {
            try {
                let infoBerikutnya = '';
                if (item.repeat && item.repeat.type) {
                    const nextMs = hitungJadwalBerikutnya(item.repeat, Math.max(sekarang, item.sendAt) + 1000, timeZone);
                    if (nextMs) {
                        await scheduledCollection.updateOne(
                            { _id: item._id },
                            { $set: { sendAt: nextMs, lastSentAt: sekarang } }
                        );
                        infoBerikutnya = `\n🔁 Jadwal berikutnya: *${formatWaktuZona(nextMs, timeZone)}*`;
                    } else {
                        await scheduledCollection.deleteOne({ _id: item._id });
                    }
                } else {
                    await scheduledCollection.deleteOne({ _id: item._id });
                }

                let opsiKirim = undefined;
                if (item.quotedWaMsg) {
                    const { BufferJSON } = require('@whiskeysockets/baileys');
                    const revivedMsg = JSON.parse(JSON.stringify(item.quotedWaMsg), BufferJSON.reviver);
                    opsiKirim = { quoted: revivedMsg };
                }

                await deps.stealthEngine.tembakOfflineJIT(sock, deps.dbConfig);
                const sent = await sock.sendMessage(item.targetJid, { text: item.text, linkPreview: false }, opsiKirim);
                await deps.stealthEngine.tembakOfflineJIT(sock, deps.dbConfig);

                const laporan = `✅ *PESAN TERJADWAL TERKIRIM*\n💬 Isi: "${item.text}"\n🕒 Terkirim: ${formatWaktuZona(Date.now(), timeZone)}${infoBerikutnya}`;
                const msgTg = await deps.kirimPesanTeksAman(deps.TG_GROUP_ID, laporan, {
                    message_thread_id: item.threadId,
                    parse_mode: 'Markdown'
                });

                if (sent && sent.key && sent.key.id && msgTg && msgTg.message_id) {
                    await deps.simpanPemetaanSent(sent.key.id, msgTg.message_id, item.threadId);
                    await deps.simpanPemetaanReply(msgTg.message_id, { waJid: item.targetJid, waMsg: sent });
                }
            } catch (errItem) {
                console.error('[SCHEDULER SEND ERROR]', errItem.message);
                await deps.kirimPesanTeksAman(
                    deps.TG_GROUP_ID,
                    `❌ *Gagal mengirim pesan terjadwal:* ${errItem.message}\n💬 Isi: "${item.text}"`,
                    { message_thread_id: item.threadId, parse_mode: 'Markdown' }
                );
            }
        }
    } catch (e) {
        console.error('[SCHEDULER LOOP ERROR]', e.message);
    } finally {
        sedangDiproses = false;
    }
}

async function cekSmartCancel(incomingJid) {
    if (!scheduledCollection) return;
    if (!deps) return;
    if (!incomingJid) return;

    try {
        const timeZone = deps.getZonaWaktu();
        const sekarang = Date.now();
        const kandidatJid = [incomingJid];
        const pn = deps.dbConfig.lidMap ? deps.dbConfig.lidMap[incomingJid] : null;
        if (pn && !kandidatJid.includes(pn)) kandidatJid.push(pn);

        if (deps.dbConfig.lidMap) {
            for (const [lidK, pnV] of Object.entries(deps.dbConfig.lidMap)) {
                if (pnV === incomingJid && !kandidatJid.includes(lidK)) {
                    kandidatJid.push(lidK);
                }
            }
        }

        const semuaJadwalKontak = await scheduledCollection.find({
            targetJid: { $in: kandidatJid }
        }).toArray();

        const daftarBatal = semuaJadwalKontak.filter((item) => {
            if (typeof item.smartCancelOverride === 'boolean') {
                return item.smartCancelOverride;
            }
            return getStatusSmartCancel(item.targetJid).aktif;
        });

        if (daftarBatal.length === 0) return;

        for (const item of daftarBatal) {
            if (item.repeat && item.repeat.type) {
                const nextMs = hitungJadwalBerikutnya(item.repeat, Math.max(sekarang, item.sendAt) + 1000, timeZone);
                if (nextMs) {
                    await scheduledCollection.updateOne({ _id: item._id }, { $set: { sendAt: nextMs } });
                    await deps.kirimPesanTeksAman(
                        deps.TG_GROUP_ID,
                        `🔕 *Siklus Jadwal Dilewati (Smart Cancel)*\nKontak membalas duluan. Jadwal berulang otomatis digeser ke siklus berikutnya:\n🕒 *${formatWaktuZona(nextMs, timeZone)}*\n💬 Pesan: "_${item.text}_"`,
                        { message_thread_id: item.threadId, parse_mode: 'Markdown' }
                    );
                }
            } else {
                await scheduledCollection.deleteOne({ _id: item._id });
                await deps.kirimPesanTeksAman(
                    deps.TG_GROUP_ID,
                    `🔕 *Jadwal Dibatalkan Otomatis (Smart Cancel)*\nKontak membalas lebih dulu sebelum jadwal terkirim.\n💬 Pesan batal: "_${item.text}_"`,
                    { message_thread_id: item.threadId, parse_mode: 'Markdown' }
                );
            }
        }
    } catch (e) {
        console.error('[SMART CANCEL ERROR]', e.message);
    }
}

async function tanganiPerintah(cmd, teksPenuh, msg, targetJid, threadId, balasPerintah) {
    if (!scheduledCollection) {
        await balasPerintah('⚠️ Database penjadwalan belum siap.');
        return true;
    }
    const timeZone = deps.getZonaWaktu();

    if (cmd === '/smartcancel') {
        if (!deps.dbConfig.smartCancelPersonal) deps.dbConfig.smartCancelPersonal = {};
        if (deps.dbConfig.smartCancelGlobal === undefined) deps.dbConfig.smartCancelGlobal = true;

        const argParts = teksPenuh.slice(cmd.length).trim().toLowerCase().split(/\s+/).filter((x) => x !== '');
        const p1 = argParts[0] ? argParts[0] : '';
        const p2 = argParts[1] ? argParts[1] : '';

        const isGlobalScope = (p1 === 'global' || p1 === 'semua' || !targetJid);
        const aksi = (p1 === 'global' || p1 === 'semua') ? p2 : p1;

        if (isGlobalScope) {
            if (aksi === 'on' || aksi === 'aktif') {
                deps.dbConfig.smartCancelGlobal = true;
                if (deps.simpanKonfigurasiDB) await deps.simpanKonfigurasiDB();
                await balasPerintah('🛡️ *Smart Cancel GLOBAL: AKTIF*\nSemua jadwal otomatis dibatalkan jika kontak membalas duluan (kecuali kontak yang dimatikan secara personal).', { parse_mode: 'Markdown' });
                return true;
            }
            if (aksi === 'off' || aksi === 'nonaktif' || aksi === 'mati') {
                deps.dbConfig.smartCancelGlobal = false;
                if (deps.simpanKonfigurasiDB) await deps.simpanKonfigurasiDB();
                await balasPerintah('🔕 *Smart Cancel GLOBAL: NONAKTIF*\nPesan terjadwal tetap dikirim meski kontak membalas duluan (kecuali kontak yang diaktifkan secara personal).', { parse_mode: 'Markdown' });
                return true;
            }
            if (aksi === 'reset') {
                deps.dbConfig.smartCancelGlobal = true;
                deps.dbConfig.smartCancelPersonal = {};
                if (deps.simpanKonfigurasiDB) await deps.simpanKonfigurasiDB();
                await balasPerintah('🔄 Pengaturan Smart Cancel Global & seluruh pengecualian personal telah direset ke *AKTIF*.', { parse_mode: 'Markdown' });
                return true;
            }

            const statusGlobalStr = deps.dbConfig.smartCancelGlobal !== false ? '🟢 AKTIF' : '🔴 NONAKTIF';
            const daftarPersonal = Object.entries(deps.dbConfig.smartCancelPersonal);
            let infoPersonalList = '_Tidak ada pengaturan khusus per kontak._';
            if (daftarPersonal.length > 0) {
                infoPersonalList = daftarPersonal.map(([j, val]) => {
                    const nm = deps.ambilInfoKontak(j, null).nama;
                    return `• ${nm}: ${val ? '🟢 ON' : '🔴 OFF'}`;
                }).join('\n');
            }

            await balasPerintah(
                `🛡️ *STATUS SMART CANCEL*\n\n🌐 Mode Global: *${statusGlobalStr}*\n\n👤 *Pengecualian Personal:*\n${infoPersonalList}\n\n_Ketik /smartcancel on atau /smartcancel off di topik kontak untuk personal, atau /smartcancel global on/off untuk keseluruhan._`,
                { parse_mode: 'Markdown' }
            );
            return true;
        }

        const canonJid = getCanonicalJid(targetJid);
        const infoKontak = deps.ambilInfoKontak(canonJid, null);

        if (aksi === 'on' || aksi === 'aktif') {
            deps.dbConfig.smartCancelPersonal[canonJid] = true;
            if (canonJid !== targetJid) delete deps.dbConfig.smartCancelPersonal[targetJid];
            if (deps.simpanKonfigurasiDB) await deps.simpanKonfigurasiDB();
            await balasPerintah(`🛡️ *Smart Cancel PERSONAL (${infoKontak.nama}): AKTIF*\nJadwal untuk kontak ini akan batal otomatis jika dia membalas duluan.`, { parse_mode: 'Markdown' });
            return true;
        }

        if (aksi === 'off' || aksi === 'nonaktif' || aksi === 'mati') {
            deps.dbConfig.smartCancelPersonal[canonJid] = false;
            if (canonJid !== targetJid) delete deps.dbConfig.smartCancelPersonal[targetJid];
            if (deps.simpanKonfigurasiDB) await deps.simpanKonfigurasiDB();
            await balasPerintah(`🔕 *Smart Cancel PERSONAL (${infoKontak.nama}): NONAKTIF*\nJadwal untuk kontak ini tetap akan terkirim meski dia membalas duluan.`, { parse_mode: 'Markdown' });
            return true;
        }

        if (aksi === 'reset' || aksi === 'default') {
            delete deps.dbConfig.smartCancelPersonal[canonJid];
            delete deps.dbConfig.smartCancelPersonal[targetJid];
            if (deps.simpanKonfigurasiDB) await deps.simpanKonfigurasiDB();
            const stNow = getStatusSmartCancel(canonJid);
            await balasPerintah(`🔄 Pengaturan personal *${infoKontak.nama}* dihapus. Kini mengikuti Global: *${stNow.aktif ? '🟢 AKTIF' : '🔴 NONAKTIF'}*.`, { parse_mode: 'Markdown' });
            return true;
        }

        const stSaatIni = getStatusSmartCancel(canonJid);
        const stGlobal = deps.dbConfig.smartCancelGlobal !== false ? '🟢 AKTIF' : '🔴 NONAKTIF';
        await balasPerintah(
            `🛡️ *SMART CANCEL — ${infoKontak.nama}*\n\n• Status Efektif: *${stSaatIni.aktif ? '🟢 AKTIF' : '🔴 NONAKTIF'}* (Sumber: *${stSaatIni.sumber}*)\n• Status Global: ${stGlobal}\n\n_Perintah: /smartcancel on, /smartcancel off, atau /smartcancel reset_`,
            { parse_mode: 'Markdown' }
        );
        return true;
    }

    if (cmd === '/jadwal') {
        if (!targetJid) {
            await balasPerintah('⚠️ Jalankan /jadwal di dalam topik kontak atau grup.');
            return true;
        }
        let sisa = teksPenuh.slice(cmd.length).trim();
        let smartCancelOverride = null;
        if (sisa.includes('-nocancel')) {
            smartCancelOverride = false;
            sisa = sisa.replace('-nocancel', '').trim();
        } else if (sisa.includes('-cancel')) {
            smartCancelOverride = true;
            sisa = sisa.replace('-cancel', '').trim();
        }

        const parsed = ekstrakArgumenWaktuDanTeks(sisa, timeZone);
        if (!parsed || !parsed.pesan) {
            await balasPerintah(
                '⚠️ *Format waktu tidak dikenali.*\n\n' +
                '*1. Sekali Kirim:*\n' +
                '• `/jadwal 10m Halo, apa kabar?`\n' +
                '• `/jadwal 14:30 Sudah makan?`\n' +
                '• `/jadwal besok 08:00 Selamat pagi`\n' +
                '• `/jadwal 25/12/2026 09:00 Selamat Natal`\n' +
                '• `/jadwal 25 des 09:00 Selamat Natal`\n\n' +
                '*2. Jadwal Berulang (Fleksibel):*\n' +
                '• `/jadwal tiap tgl 25 08:00 Bayar tagihan`\n' +
                '• `/jadwal tiap bulan 09:00 Laporan bulanan`\n' +
                '• `/jadwal tiap tahun 17/08 07:00 Dirgahayu RI`\n' +
                '• `/jadwal tiap tahun 27 sep 08:00 Selamat ultah`\n' +
                '• `/jadwal tiap hari 07:00 Selamat pagi`\n' +
                '• `/jadwal tiap senin 08:00 Semangat Senin`\n\n' +
                '_(Jika jam tidak ditulis, otomatis dijadwalkan pukul 08:00 WIB. Tambah `-nocancel` agar tidak batal otomatis)_',
                { parse_mode: 'Markdown' }
            );
            return true;
        }

        if (parsed.sendAt <= Date.now()) {
            await balasPerintah('⚠️ Waktu jadwal sudah lewat. Masukkan waktu di masa depan.');
            return true;
        }

        let quotedSerialized = null;
        if (msg.reply_to_message) {
            const targetReply = await deps.ambilPemetaanReply(msg.reply_to_message.message_id);
            if (targetReply && targetReply.waMsg) {
                const { BufferJSON } = require('@whiskeysockets/baileys');
                quotedSerialized = JSON.parse(JSON.stringify(targetReply.waMsg, BufferJSON.replacer));
            }
        }

        const stEfektif = getStatusSmartCancel(targetJid);
        const smartCancelFinal = typeof smartCancelOverride === 'boolean' ? smartCancelOverride : stEfektif.aktif;
        const sumberLabel = typeof smartCancelOverride === 'boolean' ? 'Khusus Pesan Ini' : stEfektif.sumber;

        const idBaru = `sch_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
        await scheduledCollection.insertOne({
            _id: idBaru,
            targetJid,
            threadId,
            text: parsed.pesan,
            sendAt: parsed.sendAt,
            repeat: parsed.repeat || null,
            smartCancel: smartCancelFinal,
            smartCancelOverride,
            quotedWaMsg: quotedSerialized,
            createdAt: new Date()
        });

        const infoKontak = deps.ambilInfoKontak(targetJid, null);
        const modeCancelTxt = smartCancelFinal ? `Aktif (${sumberLabel})` : `Nonaktif (${sumberLabel})`;
        const polaTxt = deskripsiRepeat(parsed.repeat);
        await balasPerintah(
            `⏰ *PESAN DIJADWALKAN*\n\n👤 Tujuan: ${infoKontak.nama}\n🔁 Pola: *${polaTxt}*\n🕒 Kirim berikutnya: *${formatWaktuZona(parsed.sendAt, timeZone)}*\n🛡️ Smart Cancel: ${modeCancelTxt}\n💬 Pesan: "${parsed.pesan}"`,
            { parse_mode: 'Markdown' }
        );
        return true;
    }

    if (cmd === '/listjadwal') {
        const filter = targetJid ? { targetJid } : {};
        const list = await scheduledCollection.find(filter).sort({ sendAt: 1 }).toArray();
        if (list.length === 0) {
            await balasPerintah('📭 Tidak ada pesan terjadwal yang aktif.');
            return true;
        }

        const baris = list.map((item, idx) => {
            const nama = deps.ambilInfoKontak(item.targetJid, null).nama;
            const waktuStr = formatWaktuZona(item.sendAt, timeZone);
            const scAktif = typeof item.smartCancelOverride === 'boolean'
                ? item.smartCancelOverride
                : getStatusSmartCancel(item.targetJid).aktif;
            const badgeSc = scAktif ? '🛡️ Auto-Batal: ON' : '🔕 Auto-Batal: OFF';
            const polaStr = item.repeat ? `🔁 ${deskripsiRepeat(item.repeat)} | ` : '';
            return `*${idx + 1}.* [${nama}] — 🕒 *${waktuStr}*\n   ${polaStr}${badgeSc}\n   💬 "${item.text}"`;
        });

        await balasPerintah(
            `📋 *DAFTAR PESAN TERJADWAL*\n\n${baris.join('\n\n')}\n\n_Gunakan /editjadwal [nomor] [waktu] [pesan] atau /bataljadwal [nomor]_`,
            { parse_mode: 'Markdown' }
        );
        return true;
    }

    if (cmd === '/editjadwal') {
        const filter = targetJid ? { targetJid } : {};
        const list = await scheduledCollection.find(filter).sort({ sendAt: 1 }).toArray();
        if (list.length === 0) {
            await balasPerintah('📭 Tidak ada jadwal yang bisa diedit.');
            return true;
        }

        const sisa = teksPenuh.slice(cmd.length).trim();
        const mIdx = sisa.match(/^(\d+)\s+([\s\S]+)$/);
        if (!mIdx) {
            await balasPerintah('⚠️ Format: `/editjadwal [nomor] [waktu_baru] [pesan_baru]`\nContoh: `/editjadwal 1 tiap tgl 10 08:00 Halo revisi`', { parse_mode: 'Markdown' });
            return true;
        }

        const nomor = parseInt(mIdx[1], 10) - 1;
        if (nomor < 0 || !list[nomor]) {
            await balasPerintah('⚠️ Nomor jadwal tidak ditemukan. Cek dengan /listjadwal.');
            return true;
        }

        const targetDoc = list[nomor];
        const argEdit = mIdx[2].trim();
        const parsed = ekstrakArgumenWaktuDanTeks(argEdit, timeZone);

        let sendAtBaru = targetDoc.sendAt;
        let repeatBaru = targetDoc.repeat || null;
        let pesanBaru = targetDoc.text;

        if (parsed && parsed.pesan) {
            if (parsed.sendAt <= Date.now()) {
                await balasPerintah('⚠️ Waktu jadwal baru sudah lewat. Masukkan waktu di masa depan.');
                return true;
            }
            sendAtBaru = parsed.sendAt;
            repeatBaru = parsed.repeat || null;
            pesanBaru = parsed.pesan;
        } else {
            const hanyaWaktu = parseWaktuJadwal(argEdit, timeZone);
            if (hanyaWaktu && hanyaWaktu.sendAt) {
                if (hanyaWaktu.sendAt <= Date.now()) {
                    await balasPerintah('⚠️ Waktu jadwal baru sudah lewat. Masukkan waktu di masa depan.');
                    return true;
                }
                sendAtBaru = hanyaWaktu.sendAt;
                repeatBaru = hanyaWaktu.repeat || null;
            } else {
                // Hanya mengedit isi pesan, pertahankan waktu & pola lama
                pesanBaru = argEdit;
            }
        }

        await scheduledCollection.updateOne(
            { _id: targetDoc._id },
            { $set: { sendAt: sendAtBaru, repeat: repeatBaru, text: pesanBaru } }
        );

        await balasPerintah(
            `✏️ *JADWAL DIPERBARUI*\n🔁 Pola: *${deskripsiRepeat(repeatBaru)}*\n🕒 Waktu berikutnya: *${formatWaktuZona(sendAtBaru, timeZone)}*\n💬 Pesan baru: "${pesanBaru}"`,
            { parse_mode: 'Markdown' }
        );
        return true;
    }

    if (cmd === '/bataljadwal') {
        const filter = targetJid ? { targetJid } : {};
        const list = await scheduledCollection.find(filter).sort({ sendAt: 1 }).toArray();
        if (list.length === 0) {
            await balasPerintah('📭 Tidak ada jadwal aktif.');
            return true;
        }

        const arg = teksPenuh.slice(cmd.length).trim().toLowerCase();
        if (arg === 'semua') {
            await scheduledCollection.deleteMany(filter);
            await balasPerintah(`🗑️ Seluruh (${list.length}) pesan terjadwal telah dibatalkan.`);
            return true;
        }

        const nomor = parseInt(arg, 10) - 1;
        if (isNaN(nomor) || nomor < 0 || !list[nomor]) {
            await balasPerintah('⚠️ Ketik `/bataljadwal [nomor]` atau `/bataljadwal semua`.', { parse_mode: 'Markdown' });
            return true;
        }

        const dihapus = list[nomor];
        await scheduledCollection.deleteOne({ _id: dihapus._id });
        await balasPerintah(`🗑️ Jadwal dibatalkan: "_${dihapus.text}_"`, { parse_mode: 'Markdown' });
        return true;
    }

    return false;
}

module.exports = {
    inisialisasiScheduler,
    hentikanScheduler,
    cekSmartCancel,
    tanganiPerintah,
    parseWaktuJadwal,
    hitungJadwalBerikutnya,
    getStatusSmartCancel
};
