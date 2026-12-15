// =========================================================================
// SCHEDULER ENGINE (Penjadwalan Pesan WA Terintegrasi MongoDB + Smart Cancel)
// =========================================================================

let scheduledCollection = null;
let timerWorker = null;
let sedangDiproses = false;
let deps = null;

function getTimezoneOffsetMs(timeZone, date = new Date()) {
    const utcDate = new Date(date.toLocaleString('en-US', { timeZone: 'UTC' }));
    const tzDate = new Date(date.toLocaleString('en-US', { timeZone }));
    return tzDate.getTime() - utcDate.getTime();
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

function parseWaktuJadwal(inputStr, timeZone) {
    if (!inputStr) return null;
    const raw = inputStr.trim().toLowerCase();
    const nowMs = Date.now();

    // 1. Format relatif: 10d, 15m, 2j, 2h, 1hari, atau kombinasi 1j30m
    const relRegex = /^(?:(\d+)\s*hari)?\s*(?:(\d+)\s*(?:j|jam|h))?\s*(?:(\d+)\s*(?:m|menit))?\s*(?:(\d+)\s*(?:d|detik|s))?$/;
    const mRel = raw.match(relRegex);
    if (mRel) {
        const hari = mRel[1] ? parseInt(mRel[1], 10) : 0;
        const jam = mRel[2] ? parseInt(mRel[2], 10) : 0;
        const menit = mRel[3] ? parseInt(mRel[3], 10) : 0;
        const detik = mRel[4] ? parseInt(mRel[4], 10) : 0;
        const totalMs = (((hari * 24 + jam) * 60 + menit) * 60 + detik) * 1000;
        if (totalMs > 0) {
            return nowMs + totalMs;
        }
    }

    const offsetMs = getTimezoneOffsetMs(timeZone, new Date(nowMs));
    const localNow = new Date(nowMs + offsetMs);

    // 2. Format jam hari ini: HH:MM atau HH.MM
    const mJam = raw.match(/^(\d{1,2})[:.](\d{2})$/);
    if (mJam) {
        const hh = parseInt(mJam[1], 10);
        const mm = parseInt(mJam[2], 10);
        if (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59) {
            const targetLocal = new Date(Date.UTC(
                localNow.getUTCFullYear(),
                localNow.getUTCMonth(),
                localNow.getUTCDate(),
                hh,
                mm,
                0,
                0
            ));
            let targetUtcMs = targetLocal.getTime() - offsetMs;
            if (targetUtcMs <= nowMs) {
                targetUtcMs += 24 * 60 * 60 * 1000;
            }
            return targetUtcMs;
        }
    }

    // 3. Format besok HH:MM
    const mBesok = raw.match(/^besok\s+(\d{1,2})[:.](\d{2})$/);
    if (mBesok) {
        const hh = parseInt(mBesok[1], 10);
        const mm = parseInt(mBesok[2], 10);
        if (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59) {
            const targetLocal = new Date(Date.UTC(
                localNow.getUTCFullYear(),
                localNow.getUTCMonth(),
                localNow.getUTCDate() + 1,
                hh,
                mm,
                0,
                0
            ));
            return targetLocal.getTime() - offsetMs;
        }
    }

    // 4. Format tanggal YYYY-MM-DD HH:MM atau DD/MM/YYYY HH:MM
    const mIso = raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})\s+(\d{1,2})[:.](\d{2})$/);
    if (mIso) {
        const y = parseInt(mIso[1], 10);
        const mo = parseInt(mIso[2], 10) - 1;
        const d = parseInt(mIso[3], 10);
        const hh = parseInt(mIso[4], 10);
        const mm = parseInt(mIso[5], 10);
        if (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59) {
            const targetLocal = new Date(Date.UTC(y, mo, d, hh, mm, 0, 0));
            return targetLocal.getTime() - offsetMs;
        }
    }

    const mIndo = raw.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})\s+(\d{1,2})[:.](\d{2})$/);
    if (mIndo) {
        const d = parseInt(mIndo[1], 10);
        const mo = parseInt(mIndo[2], 10) - 1;
        const y = parseInt(mIndo[3], 10);
        const hh = parseInt(mIndo[4], 10);
        const mm = parseInt(mIndo[5], 10);
        if (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59) {
            const targetLocal = new Date(Date.UTC(y, mo, d, hh, mm, 0, 0));
            return targetLocal.getTime() - offsetMs;
        }
    }

    return null;
}

function ekstrakArgumenWaktuDanTeks(sisaTeks, timeZone) {
    const parts = sisaTeks.trim().split(/\s+/);
    if (parts.length < 2) return null;

    // Coba gabungkan 2 token pertama dulu (untuk 'besok 08:00' atau '2026-12-20 09:00')
    if (parts.length >= 3) {
        const duaToken = parts[0] + ' ' + parts[1];
        const tsDua = parseWaktuJadwal(duaToken, timeZone);
        if (tsDua) {
            return {
                sendAt: tsDua,
                pesan: sisaTeks.trim().slice(duaToken.length).trim()
            };
        }
    }

    // Coba 1 token pertama (untuk '10m', '2j', '14:30')
    const satuToken = parts[0];
    const tsSatu = parseWaktuJadwal(satuToken, timeZone);
    if (tsSatu) {
        return {
            sendAt: tsSatu,
            pesan: sisaTeks.trim().slice(satuToken.length).trim()
        };
    }

    return null;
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
        const jatuhTempo = await scheduledCollection.find({ sendAt: { $lte: sekarang } }).sort({ sendAt: 1 }).toArray();

        for (const item of jatuhTempo) {
            try {
                await scheduledCollection.deleteOne({ _id: item._id });

                let opsiKirim = undefined;
                if (item.quotedWaMsg) {
                    const { BufferJSON } = require('@whiskeysockets/baileys');
                    const revivedMsg = JSON.parse(JSON.stringify(item.quotedWaMsg), BufferJSON.reviver);
                    opsiKirim = { quoted: revivedMsg };
                }

                await deps.stealthEngine.tembakOfflineJIT(sock, deps.dbConfig);
                const sent = await sock.sendMessage(item.targetJid, { text: item.text, linkPreview: false }, opsiKirim);
                await deps.stealthEngine.tembakOfflineJIT(sock, deps.dbConfig);

                const laporan = `✅ *PESAN TERJADWAL TERKIRIM*\n💬 Isi: "${item.text}"\n🕒 Waktu: ${formatWaktuZona(Date.now(), deps.getZonaWaktu())}`;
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

        const daftarBatal = await scheduledCollection.find({
            targetJid: { $in: kandidatJid },
            smartCancel: true
        }).toArray();

        if (daftarBatal.length === 0) return;

        await scheduledCollection.deleteMany({
            _id: { $in: daftarBatal.map((d) => d._id) }
        });

        for (const batal of daftarBatal) {
            await deps.kirimPesanTeksAman(
                deps.TG_GROUP_ID,
                `🔕 *Jadwal Dibatalkan Otomatis (Smart Cancel)*\nKontak membalas lebih dulu sebelum jadwal terkirim.\n💬 Pesan batal: "_${batal.text}_"`,
                { message_thread_id: batal.threadId, parse_mode: 'Markdown' }
            );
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

    if (cmd === '/jadwal') {
        if (!targetJid) {
            await balasPerintah('⚠️ Jalankan `/jadwal` di dalam topik kontak atau grup.', { parse_mode: 'Markdown' });
            return true;
        }
        let sisa = teksPenuh.slice(cmd.length).trim();
        let smartCancel = true;
        if (sisa.includes('-nocancel')) {
            smartCancel = false;
            sisa = sisa.replace('-nocancel', '').trim();
        }

        const parsed = ekstrakArgumenWaktuDanTeks(sisa, timeZone);
        if (!parsed || !parsed.pesan) {
            await balasPerintah(
                '⚠️ *Format salah.*\nContoh:\n• `/jadwal 10m Halo, apa kabar?`\n• `/jadwal 2j Pengingat rapat`\n• `/jadwal 14:30 Sudah makan?`\n• `/jadwal besok 08:00 Selamat pagi`\n• `/jadwal 2026-12-20 09:00 Selamat ulang tahun`\n_(Tambahkan `-nocancel` jika tidak ingin batal otomatis saat dibalas)_',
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

        const idBaru = `sch_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
        await scheduledCollection.insertOne({
            _id: idBaru,
            targetJid,
            threadId,
            text: parsed.pesan,
            sendAt: parsed.sendAt,
            smartCancel,
            quotedWaMsg: quotedSerialized,
            createdAt: new Date()
        });

        const infoKontak = deps.ambilInfoKontak(targetJid, null);
        const modeCancelTxt = smartCancel ? 'Aktif (batal jika dibalas)' : 'Nonaktif';
        await balasPerintah(
            `⏰ *PESAN DIJADWALKAN*\n\n👤 Tujuan: ${infoKontak.nama}\n🕒 Kirim pada: *${formatWaktuZona(parsed.sendAt, timeZone)}*\n🛡️ Smart Cancel: ${modeCancelTxt}\n💬 Pesan: "${parsed.pesan}"`,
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
            return `*${idx + 1}.* [${nama}] — 🕒 *${waktuStr}*\n   💬 "${item.text}"`;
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
            await balasPerintah('⚠️ Format: `/editjadwal [nomor] [waktu_baru] [pesan_baru]`\nContoh: `/editjadwal 1 15:00 Halo revisi`', { parse_mode: 'Markdown' });
            return true;
        }

        const nomor = parseInt(mIdx[1], 10) - 1;
        if (nomor < 0 || !list[nomor]) {
            await balasPerintah('⚠️ Nomor jadwal tidak ditemukan. Cek dengan `/listjadwal`.', { parse_mode: 'Markdown' });
            return true;
        }

        const parsed = ekstrakArgumenWaktuDanTeks(mIdx[2], timeZone);
        if (!parsed || !parsed.pesan) {
            await balasPerintah('⚠️ Format waktu/pesan baru tidak valid. Contoh: `/editjadwal 1 30m Teks baru`', { parse_mode: 'Markdown' });
            return true;
        }

        const targetDoc = list[nomor];
        await scheduledCollection.updateOne(
            { _id: targetDoc._id },
            { $set: { sendAt: parsed.sendAt, text: parsed.pesan } }
        );

        await balasPerintah(
            `✏️ *JADWAL DIPERBARUI*\n🕒 Waktu baru: *${formatWaktuZona(parsed.sendAt, timeZone)}*\n💬 Pesan baru: "${parsed.pesan}"`,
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
    parseWaktuJadwal
};
