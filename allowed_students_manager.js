// =========================================================================
// إدارة الأسماء والأكواد المسموحة من لوحة التحكم (مزامنة فورية مع Firebase)
// =========================================================================
(function () {
    const FB_NODE = 'allowed_students_extra';
    const LS_KEY = 'allowed_students_extra';
    let _loadedFromFirebase = false;
    let _loadPromise = null;
    let _pendingExcelAnalysis = null;
    let _pendingExcelFileName = '';

    function getFirebaseDb() {
        if (typeof db !== 'undefined' && db && typeof db.ref === 'function') return db;
        if (typeof firebase !== 'undefined' && firebase.database) return firebase.database();
        return null;
    }

    function toAsciiDigits(str) {
        return String(str || '').replace(/[٠-٩]/g, d => String(d.charCodeAt(0) - 0x0660));
    }

    function normCode(code) {
        if (typeof window.normalizeStudentCode === 'function') {
            return window.normalizeStudentCode(code);
        }
        return toAsciiDigits(code).trim().replace(/[\s\-_]+/g, '').toUpperCase();
    }

    function normName(name) {
        if (typeof window.normalizeArabicName === 'function') {
            return window.normalizeArabicName(name);
        }
        return String(name || '').trim().replace(/\s+/g, ' ');
    }

    function isValidCode(code) {
        if (typeof window.isValidSingleStudentCode === 'function') {
            return window.isValidSingleStudentCode(code);
        }
        const cleaned = toAsciiDigits(code).trim().toUpperCase();
        return /^[A-Z]{2,3}-?\d{3,5}$/.test(cleaned);
    }

    function cleanDisplayName(name) {
        return String(name || '')
            .replace(/[\t\r\n]+/g, ' ')
            .replace(/[.,،;:|\\()\[\]{}]+/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
    }

    function cleanDisplayCode(code) {
        return toAsciiDigits(code).trim().toUpperCase().replace(/\s+/g, '');
    }

    function escapeHtml(str) {
        return String(str || '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    // تحليل سطر واحد أو نص يحتوي عدة أسماء وأكواد بأي ترتيب (الكود قبل الاسم أو بعده)
    function parseBulkAllowedText(rawText) {
        const text = String(rawText || '').trim();
        if (!text) return [];

        // تقسيم على الأسطر أو الفاصل "/"
        const rawSegments = text
            .split(/[\r\n\/]+/)
            .map(s => s.trim())
            .filter(Boolean);

        const results = [];
        const codeRegex = /[A-Za-z]{2,3}-?[0-9٠-٩]{3,5}/;

        rawSegments.forEach((seg, idx) => {
            const match = seg.match(codeRegex);
            if (!match) {
                results.push({
                    raw: seg,
                    lineNum: idx + 1,
                    ok: false,
                    error: 'لم يتم العثور على كود جامعي صالح (مثال: HE0099 أو KLM-817)'
                });
                return;
            }

            const code = cleanDisplayCode(match[0]);
            const namePart = seg.slice(0, match.index) + ' ' + seg.slice(match.index + match[0].length);
            const name = cleanDisplayName(namePart);

            if (!isValidCode(code)) {
                results.push({
                    raw: seg,
                    lineNum: idx + 1,
                    code,
                    name,
                    ok: false,
                    error: 'صيغة الكود غير صالحة (يجب أن يكون 2-3 حروف إنجليزية ثم 3-5 أرقام)'
                });
                return;
            }

            const wordCount = name.split(/\s+/).filter(Boolean).length;
            if (wordCount < 2) {
                results.push({
                    raw: seg,
                    lineNum: idx + 1,
                    code,
                    name,
                    ok: false,
                    error: 'الاسم ناقص أو غير مكتوب بشكل صحيح'
                });
                return;
            }

            results.push({
                raw: seg,
                lineNum: idx + 1,
                code,
                name,
                ok: true
            });
        });

        return results;
    }

    // فحص التكرار مقابل القائمة الأساسية + القائمة المضافة في Firebase (بالكود أو بالاسم)
    function findExistingEntry(code, name) {
        const all = typeof window.getAllAllowedStudents === 'function'
            ? window.getAllAllowedStudents()
            : (window.ALLOWED_STUDENTS_DB || []).concat(window.ALLOWED_STUDENTS_EXTRA || []);

        const nc = normCode(code);
        const nn = normName(name);
        let nameMatchItem = null;

        for (let i = 0; i < all.length; i++) {
            const item = all[i];
            if (!item) continue;

            const sameCode = nc && normCode(item.code) === nc;
            const sameName = nn && (
                normName(item.name) === nn ||
                (typeof window.isArabicNameMatch === 'function' && (
                    window.isArabicNameMatch(name, item.name) &&
                    window.isArabicNameMatch(item.name, name)
                ))
            );

            if (sameCode) {
                return { type: sameName ? 'exact' : 'code_exists', existing: item };
            }
            if (sameName && !nameMatchItem) {
                nameMatchItem = item;
            }
        }

        if (nameMatchItem) {
            return { type: 'name_exists', existing: nameMatchItem };
        }
        return null;
    }

    function formatDuplicateReason(dup, code, name) {
        if (!dup || !dup.existing) return '';
        if (dup.type === 'exact') {
            return `الاسم والكود موجودان مسبقاً: <b>${escapeHtml(dup.existing.code)}</b> — ${escapeHtml(dup.existing.name)}`;
        }
        if (dup.type === 'code_exists') {
            return `الكود <b>${escapeHtml(code)}</b> مستخدم مسبقاً للطالب: ${escapeHtml(dup.existing.name)}`;
        }
        return `الاسم <b>${escapeHtml(name)}</b> موجود مسبقاً بكود آخر: <b>${escapeHtml(dup.existing.code)}</b> (${escapeHtml(dup.existing.name)})`;
    }

    function applySnapshot(snapshot) {
        const list = [];
        if (snapshot && typeof snapshot.forEach === 'function') {
            snapshot.forEach(child => {
                const val = child.val();
                if (val && val.code && val.name) {
                    list.push({
                        code: String(val.code),
                        name: String(val.name),
                        addedAt: val.addedAt || '',
                        _fbKey: child.key
                    });
                }
            });
        }
        window.ALLOWED_STUDENTS_EXTRA = list;
        _loadedFromFirebase = true;
        try {
            localStorage.setItem(LS_KEY, JSON.stringify(list));
        } catch (_) {}
        renderAllowedStudentsList();
    }

    // مزامنة فورية عند تحميل الصفحة
    function initFirebaseSync() {
        const fbDb = getFirebaseDb();
        if (!fbDb) return;

        try {
            fbDb.ref(FB_NODE).on('value', (snapshot) => {
                applySnapshot(snapshot);
            }, (err) => {
                console.warn('allowed_students_extra listener warning:', err);
            });
        } catch (e) {
            console.warn('allowed_students_extra init warning:', e);
        }
    }

    window.ensureAllowedStudentsLoaded = async function () {
        if (_loadedFromFirebase) return window.ALLOWED_STUDENTS_EXTRA || [];
        const fbDb = getFirebaseDb();
        if (!fbDb) return window.ALLOWED_STUDENTS_EXTRA || [];

        if (!_loadPromise) {
            _loadPromise = fbDb.ref(FB_NODE).once('value')
                .then(snapshot => {
                    applySnapshot(snapshot);
                    return window.ALLOWED_STUDENTS_EXTRA || [];
                })
                .catch(err => {
                    console.warn('ensureAllowedStudentsLoaded warning:', err);
                    return window.ALLOWED_STUDENTS_EXTRA || [];
                });
        }
        return _loadPromise;
    };

    function showManagerAlert(html, type) {
        const el = document.getElementById('allowed-mgr-alert');
        if (!el) return;
        el.style.display = 'block';
        if (type === 'success') {
            el.style.background = '#e8f5e9';
            el.style.color = '#1b5e20';
            el.style.borderColor = '#a5d6a7';
        } else if (type === 'warn') {
            el.style.background = '#fff8e1';
            el.style.color = '#8d6e00';
            el.style.borderColor = '#ffe082';
        } else {
            el.style.background = '#ffebee';
            el.style.color = '#c62828';
            el.style.borderColor = '#ffcdd2';
        }
        el.innerHTML = html;
    }

    function renderAllowedStudentsList() {
        const tbody = document.getElementById('allowed-mgr-tbody');
        const extraCountEl = document.getElementById('allowed-mgr-extra-count');
        const totalCountEl = document.getElementById('allowed-mgr-total-count');
        const searchEl = document.getElementById('allowed-mgr-search');
        const searchAllEl = document.getElementById('allowed-mgr-search-all');

        const baseList = Array.isArray(window.ALLOWED_STUDENTS_DB) ? window.ALLOWED_STUDENTS_DB : [];
        const extraList = Array.isArray(window.ALLOWED_STUDENTS_EXTRA) ? window.ALLOWED_STUDENTS_EXTRA : [];

        if (extraCountEl) extraCountEl.textContent = extraList.length.toLocaleString('en-US');
        if (totalCountEl) totalCountEl.textContent = (baseList.length + extraList.length).toLocaleString('en-US');

        if (!tbody) return;

        const q = (searchEl ? searchEl.value : '').trim();
        const searchAll = Boolean(searchAllEl && searchAllEl.checked);
        const normQ = normName(q);
        const normQCode = normCode(q);

        let rowsToShow = [];
        if (searchAll && q.length >= 2) {
            const extraTagged = extraList.slice().reverse().map(x => ({ ...x, _source: 'extra' }));
            const baseTagged = baseList.map(x => ({ ...x, _source: 'base' }));
            rowsToShow = extraTagged.concat(baseTagged).filter(item => {
                return (normQ && normName(item.name).includes(normQ)) ||
                    (normQCode && normCode(item.code).includes(normQCode));
            }).slice(0, 100);
        } else {
            rowsToShow = extraList.slice().reverse().map(x => ({ ...x, _source: 'extra' }));
            if (q) {
                rowsToShow = rowsToShow.filter(item => {
                    return (normQ && normName(item.name).includes(normQ)) ||
                        (normQCode && normCode(item.code).includes(normQCode));
                });
            }
        }

        if (rowsToShow.length === 0) {
            tbody.innerHTML = `<tr><td colspan="4" style="text-align:center; color:#777; padding:1rem;">${
                q ? 'لا توجد نتائج مطابقة للبحث.' : 'لا توجد أسماء مضافة من لوحة التحكم بعد.'
            }</td></tr>`;
            return;
        }

        tbody.innerHTML = rowsToShow.map((item, idx) => {
            const actionCell = item._source === 'extra' && item._fbKey
                ? `<button type="button" class="btn btn-gold" style="padding:0.25rem 0.6rem; font-size:0.8rem; background:#d32f2f; color:#fff;" onclick="window.deleteAllowedExtraStudent('${escapeHtml(item._fbKey)}', '${escapeHtml(item.code)}')">🗑️ حذف</button>`
                : `<span style="font-size:0.8rem; color:#666;">القائمة الأساسية</span>`;
            return `<tr>
                <td style="text-align:center;">${idx + 1}</td>
                <td style="direction:ltr; text-align:center; font-weight:bold; color:#0d47a1;">${escapeHtml(item.code)}</td>
                <td>${escapeHtml(item.name)}</td>
                <td style="text-align:center;">${actionCell}</td>
            </tr>`;
        }).join('');
    }

    // التحقق من اسم وكود واحد قبل الإضافة (بدون حفظ)
    window.verifySingleAllowedStudent = async function () {
        const codeEl = document.getElementById('allowed-single-code');
        const nameEl = document.getElementById('allowed-single-name');
        if (!codeEl || !nameEl) return;

        const code = cleanDisplayCode(codeEl.value);
        const name = cleanDisplayName(nameEl.value);

        if (!code && !name) {
            showManagerAlert('يرجى إدخال الكود أو الاسم للتحقق.', 'error');
            return;
        }
        if (code && !isValidCode(code)) {
            showManagerAlert('❌ صيغة الكود غير صالحة (يجب أن يبدأ بـ 2 إلى 3 حروف إنجليزية ثم 3 إلى 5 أرقام).', 'error');
            return;
        }

        await window.ensureAllowedStudentsLoaded();
        const dup = findExistingEntry(code, name);
        if (dup) {
            showManagerAlert(`⚠️ مكرر — ${formatDuplicateReason(dup, code, name)}`, 'warn');
        } else {
            showManagerAlert(`✅ غير موجود سابقاً — يمكن إضافة <b>${escapeHtml(code || '(بدون كود)')}</b> ${escapeHtml(name)} بدون تكرار.`, 'success');
        }
    };

    // إضافة اسم وكود واحد
    window.addSingleAllowedStudent = async function () {
        const codeEl = document.getElementById('allowed-single-code');
        const nameEl = document.getElementById('allowed-single-name');
        const btn = document.getElementById('allowed-single-add-btn');
        if (!codeEl || !nameEl) return;

        const code = cleanDisplayCode(codeEl.value);
        const name = cleanDisplayName(nameEl.value);

        if (!code || !name) {
            showManagerAlert('يرجى إدخال الكود الجامعي والاسم الكامل.', 'error');
            return;
        }
        if (!isValidCode(code)) {
            showManagerAlert('صيغة الكود غير صالحة. يجب أن يبدأ بـ 2 إلى 3 حروف إنجليزية ثم 3 إلى 5 أرقام (مثال: HE0099 أو KLM-817).', 'error');
            return;
        }
        if (name.split(/\s+/).filter(Boolean).length < 2) {
            showManagerAlert('يرجى إدخال الاسم الثلاثي أو الرباعي بشكل صحيح.', 'error');
            return;
        }

        await window.ensureAllowedStudentsLoaded();

        const dup = findExistingEntry(code, name);
        if (dup) {
            showManagerAlert(`⚠️ لم تتم الإضافة (مكرر) — ${formatDuplicateReason(dup, code, name)}`, 'warn');
            return;
        }

        const fbDb = getFirebaseDb();
        if (!fbDb) {
            showManagerAlert('تعذر الاتصال بقاعدة البيانات Firebase.', 'error');
            return;
        }

        if (btn) { btn.disabled = true; btn.textContent = '⏳ جاري الحفظ...'; }
        try {
            await fbDb.ref(FB_NODE).push({
                code: code,
                name: name,
                addedAt: new Date().toISOString()
            });
            codeEl.value = '';
            nameEl.value = '';
            showManagerAlert(`✅ تمت إضافة الطالب بنجاح وتفعيله فوراً في التطبيق: <b>${escapeHtml(code)}</b> — ${escapeHtml(name)}`, 'success');
        } catch (err) {
            console.error('addSingleAllowedStudent error:', err);
            showManagerAlert('❌ تعذر الحفظ في Firebase: ' + escapeHtml(err && err.message ? err.message : err), 'error');
        } finally {
            if (btn) { btn.disabled = false; btn.textContent = '➕ إضافة الاسم والكود'; }
        }
    };

    function isHeaderRow(cells) {
        const joined = cells.map(c => String(c || '').trim().toLowerCase()).join(' ');
        if (!joined) return true;
        const hasCodeToken = cells.some(c => /^[A-Za-z]{2,3}-?[0-9٠-٩]{3,5}$/.test(String(c || '').trim()));
        if (hasCodeToken) return false;
        return /(كود|الكود|\bcode\b|\bcod\b|الاسم|اسم الطالب|الثلاثي|الرباعي|التسلسل)/.test(joined);
    }

    // قراءة صفوف ملف Excel واستخراج (الكود + الاسم) تلقائياً بأي ترتيب للأعمدة
    function parseExcelRows(rows) {
        const results = [];
        const codeExactRegex = /^[A-Za-z]{2,3}-?[0-9٠-٩]{3,5}$/;
        const codeInlineRegex = /[A-Za-z]{2,3}-?[0-9٠-٩]{3,5}/;

        (rows || []).forEach((row, idx) => {
            if (!Array.isArray(row)) return;
            const nonEmpty = row
                .map(c => String(c == null ? '' : c).trim())
                .filter(Boolean);
            if (nonEmpty.length === 0) return;

            // تخطي صف العناوين (مثل: كود | اسم الطالب)
            if (idx < 3 && isHeaderRow(nonEmpty)) return;

            const rowNum = idx + 1;
            let code = '';
            let codeCellIdx = -1;

            for (let i = 0; i < nonEmpty.length; i++) {
                const candidate = cleanDisplayCode(nonEmpty[i]);
                if (codeExactRegex.test(candidate)) {
                    code = candidate;
                    codeCellIdx = i;
                    break;
                }
            }

            let name = '';
            if (codeCellIdx !== -1) {
                // البحث عن خلية الاسم العربي (تجاهل الأرقام التسلسلية)
                const arabicCells = nonEmpty.filter((cell, i) => i !== codeCellIdx && /[\u0600-\u06FF]/.test(cell));
                if (arabicCells.length > 0) {
                    // اختيار أطول نص عربي في الصف (اسم الطالب)
                    arabicCells.sort((a, b) => b.length - a.length);
                    name = cleanDisplayName(arabicCells[0]);
                }
            } else if (nonEmpty.length === 1) {
                // في حال كان الاسم والكود مدمجين في خلية واحدة
                const m = nonEmpty[0].match(codeInlineRegex);
                if (m) {
                    code = cleanDisplayCode(m[0]);
                    name = cleanDisplayName(nonEmpty[0].slice(0, m.index) + ' ' + nonEmpty[0].slice(m.index + m[0].length));
                }
            }

            const rawPreview = nonEmpty.join(' | ');
            if (!code || !isValidCode(code)) {
                results.push({
                    raw: rawPreview,
                    lineNum: rowNum,
                    code,
                    name,
                    ok: false,
                    error: 'لم يتم العثور على كود جامعي صالح في هذا الصف'
                });
                return;
            }

            if (name.split(/\s+/).filter(Boolean).length < 2) {
                results.push({
                    raw: rawPreview,
                    lineNum: rowNum,
                    code,
                    name,
                    ok: false,
                    error: 'الاسم ناقص أو غير موجود في هذا الصف'
                });
                return;
            }

            results.push({
                raw: rawPreview,
                lineNum: rowNum,
                code,
                name,
                ok: true
            });
        });

        return results;
    }

    function analyzeParsedItems(parsed) {
        const toAdd = [];
        const skippedDup = [];
        const invalidRows = [];
        const seenCodesInBatch = new Set();
        const seenNamesInBatch = new Set();

        (parsed || []).forEach(item => {
            if (!item.ok) {
                invalidRows.push(`صف ${item.lineNum}: "${escapeHtml(item.raw)}" (${escapeHtml(item.error)})`);
                return;
            }
            const nc = normCode(item.code);
            const nn = normName(item.name);

            if (seenCodesInBatch.has(nc)) {
                skippedDup.push(`<b>${escapeHtml(item.code)}</b> — ${escapeHtml(item.name)} (الكود مكرر داخل الملف)`);
                return;
            }
            if (seenNamesInBatch.has(nn)) {
                skippedDup.push(`<b>${escapeHtml(item.code)}</b> — ${escapeHtml(item.name)} (الاسم مكرر داخل الملف)`);
                return;
            }
            const dup = findExistingEntry(item.code, item.name);
            if (dup) {
                skippedDup.push(formatDuplicateReason(dup, item.code, item.name));
                return;
            }
            seenCodesInBatch.add(nc);
            seenNamesInBatch.add(nn);
            toAdd.push({ code: item.code, name: item.name });
        });

        return { parsed: parsed || [], toAdd, skippedDup, invalidRows };
    }

    function updateExcelUiState(fileName, analysis) {
        const statusEl = document.getElementById('allowed-excel-file-info');
        const saveBtn = document.getElementById('allowed-excel-save-btn');
        if (statusEl) {
            if (!fileName || !analysis) {
                statusEl.textContent = 'لم يتم اختيار ملف بعد.';
                statusEl.style.color = '#666';
            } else {
                statusEl.innerHTML = `📄 الملف: <b>${escapeHtml(fileName)}</b> — جاهز للإضافة: <b style="color:#1e7e34;">${analysis.toAdd.length}</b> | مكرر: <b style="color:#b26a00;">${analysis.skippedDup.length}</b> | أخطاء: <b style="color:#c62828;">${analysis.invalidRows.length}</b>`;
                statusEl.style.color = '#222';
            }
        }
        if (saveBtn) {
            saveBtn.disabled = !(analysis && analysis.toAdd.length > 0);
            saveBtn.textContent = (analysis && analysis.toAdd.length > 0)
                ? `📥 اعتماد وإضافة (${analysis.toAdd.length}) طالب من Excel`
                : '📥 اعتماد وإضافة الجاهز من Excel';
        }
    }

    window.triggerAllowedExcelUpload = function () {
        const input = document.getElementById('allowed-excel-file');
        if (input) {
            input.value = '';
            input.click();
        }
    };

    window.handleAllowedExcelFile = async function (event) {
        const file = event && event.target && event.target.files ? event.target.files[0] : null;
        if (!file) return;

        if (typeof XLSX === 'undefined') {
            showManagerAlert('❌ مكتبة قراءة ملفات Excel (XLSX) غير محمّلة.', 'error');
            return;
        }

        try {
            const buffer = await file.arrayBuffer();
            const workbook = XLSX.read(new Uint8Array(buffer), { type: 'array' });
            let allRows = [];
            workbook.SheetNames.forEach(sheetName => {
                const ws = workbook.Sheets[sheetName];
                const sheetRows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' });
                allRows = allRows.concat(sheetRows);
            });

            await window.ensureAllowedStudentsLoaded();
            const parsed = parseExcelRows(allRows);
            const analysis = analyzeParsedItems(parsed);

            _pendingExcelAnalysis = analysis;
            _pendingExcelFileName = file.name;
            updateExcelUiState(file.name, analysis);

            if (parsed.length === 0) {
                showManagerAlert('⚠️ الملف فارغ أو لا يحتوي على صفوف بيانات صالحة.', 'warn');
                return;
            }

            let msg = `🔍 نتيجة فحص الملف <b>${escapeHtml(file.name)}</b>: جاهز للإضافة <b>${analysis.toAdd.length}</b> | مكرر <b>${analysis.skippedDup.length}</b> | أخطاء <b>${analysis.invalidRows.length}</b>`;
            if (analysis.skippedDup.length) {
                msg += `<br><br>⚠️ <b>المكررات التي سيتم تجاهلها (${analysis.skippedDup.length}):</b><br>• ${analysis.skippedDup.slice(0, 10).join('<br>• ')}${analysis.skippedDup.length > 10 ? `<br>... و ${analysis.skippedDup.length - 10} أخرى` : ''}`;
            }
            if (analysis.invalidRows.length) {
                msg += `<br><br>❌ <b>صفوف بها أخطاء (${analysis.invalidRows.length}):</b><br>• ${analysis.invalidRows.slice(0, 10).join('<br>• ')}${analysis.invalidRows.length > 10 ? `<br>... و ${analysis.invalidRows.length - 10} أخرى` : ''}`;
            }
            if (analysis.toAdd.length > 0) {
                msg += `<br><br>اضغط زر <b>«اعتماد وإضافة (${analysis.toAdd.length}) طالب من Excel»</b> لحفظهم وتفعيلهم فوراً.`;
            }
            showManagerAlert(msg, analysis.invalidRows.length ? 'error' : (analysis.skippedDup.length ? 'warn' : 'success'));
        } catch (err) {
            console.error('handleAllowedExcelFile error:', err);
            _pendingExcelAnalysis = null;
            _pendingExcelFileName = '';
            updateExcelUiState('', null);
            showManagerAlert('❌ تعذر قراءة ملف Excel: ' + escapeHtml(err && err.message ? err.message : err), 'error');
        }
    };

    window.saveAllowedExcelStudents = async function () {
        if (!_pendingExcelAnalysis || !_pendingExcelAnalysis.toAdd.length) {
            showManagerAlert('يرجى اختيار ملف Excel يحتوي على أسماء جديدة أولاً.', 'warn');
            return;
        }

        await window.ensureAllowedStudentsLoaded();
        // إعادة التحقق لحظة الحفظ لضمان عدم حدوث أي تكرار
        const freshAnalysis = analyzeParsedItems(_pendingExcelAnalysis.parsed);
        const { toAdd, skippedDup, invalidRows } = freshAnalysis;

        if (toAdd.length === 0) {
            _pendingExcelAnalysis = null;
            _pendingExcelFileName = '';
            updateExcelUiState('', null);
            showManagerAlert('⚠️ جميع الأسماء في الملف أصبحت موجودة مسبقاً ولم يُضف أي سجل جديد.', 'warn');
            return;
        }

        const fbDb = getFirebaseDb();
        if (!fbDb) {
            showManagerAlert('تعذر الاتصال بقاعدة البيانات Firebase.', 'error');
            return;
        }

        const saveBtn = document.getElementById('allowed-excel-save-btn');
        if (saveBtn) { saveBtn.disabled = true; saveBtn.textContent = '⏳ جاري الحفظ في قاعدة البيانات...'; }

        try {
            const updates = {};
            const now = new Date().toISOString();
            toAdd.forEach(item => {
                const newKey = fbDb.ref(FB_NODE).push().key;
                updates[`${FB_NODE}/${newKey}`] = {
                    code: item.code,
                    name: item.name,
                    addedAt: now
                };
            });
            await fbDb.ref().update(updates);

            const savedFileName = _pendingExcelFileName;
            _pendingExcelAnalysis = null;
            _pendingExcelFileName = '';
            updateExcelUiState('', null);

            let msg = `✅ تمت إضافة <b>${toAdd.length}</b> طالب جديد من الملف <b>${escapeHtml(savedFileName)}</b> وتفعيلهم فوراً في التطبيق.`;
            if (skippedDup.length) {
                msg += `<br>⚠️ تم تجاهل <b>${skippedDup.length}</b> سجل مكرر.`;
            }
            if (invalidRows.length) {
                msg += `<br>❌ تم تخطي <b>${invalidRows.length}</b> صف لوجود خطأ في الصيغة.`;
            }
            showManagerAlert(msg, invalidRows.length ? 'warn' : 'success');
        } catch (err) {
            console.error('saveAllowedExcelStudents error:', err);
            showManagerAlert('❌ تعذر حفظ الدفعة في Firebase: ' + escapeHtml(err && err.message ? err.message : err), 'error');
            updateExcelUiState(_pendingExcelFileName, _pendingExcelAnalysis);
        }
    };

    window.clearAllowedExcelSelection = function () {
        _pendingExcelAnalysis = null;
        _pendingExcelFileName = '';
        const input = document.getElementById('allowed-excel-file');
        if (input) input.value = '';
        updateExcelUiState('', null);
        const alertEl = document.getElementById('allowed-mgr-alert');
        if (alertEl) alertEl.style.display = 'none';
    };

    window.downloadAllowedExcelTemplate = function () {
        if (typeof XLSX === 'undefined') {
            showManagerAlert('❌ مكتبة Excel غير محمّلة.', 'error');
            return;
        }
        const ws = XLSX.utils.aoa_to_sheet([
            ['الكود', 'اسم الطالب'],
            ['HE0901', 'مثال اسم الطالب الرباعي'],
            ['KLM-902', 'مثال اسم طالب آخر']
        ]);
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, 'الطلبة');
        XLSX.writeFile(wb, 'نموذج_اضافة_الاسماء_والاكواد.xlsx');
    };

    function analyzeBulkBatch(rawText) {
        return analyzeParsedItems(parseBulkAllowedText(rawText));
    }

    // التحقق من دفعة أسماء وأكواد قبل الإضافة (بدون حفظ)
    window.verifyBulkAllowedStudents = async function () {
        const textarea = document.getElementById('allowed-bulk-text');
        if (!textarea) return;

        await window.ensureAllowedStudentsLoaded();
        const { parsed, toAdd, skippedDup, invalidRows } = analyzeBulkBatch(textarea.value);
        if (parsed.length === 0) {
            showManagerAlert('يرجى لصق الأسماء والأكواد أولاً للتحقق منها.', 'error');
            return;
        }

        let msg = `🔍 نتيجة التحقق: جاهز للإضافة <b>${toAdd.length}</b> | مكرر <b>${skippedDup.length}</b> | أخطاء <b>${invalidRows.length}</b>`;
        if (skippedDup.length) {
            msg += `<br><br>⚠️ <b>المكررات التي سيتم تجاهلها:</b><br>• ${skippedDup.slice(0, 10).join('<br>• ')}${skippedDup.length > 10 ? `<br>... و ${skippedDup.length - 10} أخرى` : ''}`;
        }
        if (invalidRows.length) {
            msg += `<br><br>❌ <b>أسطر بها أخطاء:</b><br>• ${invalidRows.slice(0, 10).join('<br>• ')}`;
        }
        showManagerAlert(msg, invalidRows.length ? 'error' : (skippedDup.length ? 'warn' : 'success'));
    };

    // إضافة عدة أسماء وأكواد دفعة واحدة
    window.addBulkAllowedStudents = async function () {
        const textarea = document.getElementById('allowed-bulk-text');
        const btn = document.getElementById('allowed-bulk-add-btn');
        if (!textarea) return;

        await window.ensureAllowedStudentsLoaded();
        const { parsed, toAdd, skippedDup, invalidRows } = analyzeBulkBatch(textarea.value);
        if (parsed.length === 0) {
            showManagerAlert('يرجى لصق الأسماء والأكواد أولاً (كل طالب في سطر أو مفصول بـ /).', 'error');
            return;
        }

        if (toAdd.length === 0) {
            let msg = 'لم تتم إضافة أي سجل جديد (جميع السجلات مكررة أو غير صالحة).';
            if (skippedDup.length) msg += `<br><br>⚠️ <b>المكررات (${skippedDup.length}):</b><br>• ${skippedDup.slice(0, 8).join('<br>• ')}${skippedDup.length > 8 ? `<br>... و ${skippedDup.length - 8} أخرى` : ''}`;
            if (invalidRows.length) msg += `<br><br>❌ <b>أخطاء (${invalidRows.length}):</b><br>• ${invalidRows.slice(0, 8).join('<br>• ')}`;
            showManagerAlert(msg, invalidRows.length ? 'error' : 'warn');
            return;
        }

        const fbDb = getFirebaseDb();
        if (!fbDb) {
            showManagerAlert('تعذر الاتصال بقاعدة البيانات Firebase.', 'error');
            return;
        }

        if (btn) { btn.disabled = true; btn.textContent = '⏳ جاري إضافة الدفعة...'; }
        try {
            const updates = {};
            const now = new Date().toISOString();
            toAdd.forEach(item => {
                const newKey = fbDb.ref(FB_NODE).push().key;
                updates[`${FB_NODE}/${newKey}`] = {
                    code: item.code,
                    name: item.name,
                    addedAt: now
                };
            });
            await fbDb.ref().update(updates);

            let msg = `✅ تمت إضافة <b>${toAdd.length}</b> طالب جديد بنجاح وتفعيلهم فوراً في التطبيق.`;
            if (skippedDup.length) {
                msg += `<br><br>⚠️ <b>تم تجاهل ${skippedDup.length} مكرر (موجود مسبقاً):</b><br>• ${skippedDup.slice(0, 8).join('<br>• ')}${skippedDup.length > 8 ? `<br>... و ${skippedDup.length - 8} أخرى` : ''}`;
            }
            if (invalidRows.length) {
                msg += `<br><br>❌ <b>لم تُضف ${invalidRows.length} أسطر لوجود خطأ:</b><br>• ${invalidRows.slice(0, 8).join('<br>• ')}`;
            } else {
                textarea.value = '';
            }
            showManagerAlert(msg, invalidRows.length ? 'warn' : 'success');
        } catch (err) {
            console.error('addBulkAllowedStudents error:', err);
            showManagerAlert('❌ تعذر حفظ الدفعة في Firebase: ' + escapeHtml(err && err.message ? err.message : err), 'error');
        } finally {
            if (btn) { btn.disabled = false; btn.textContent = '📥 إضافة جميع الأسماء دفعة واحدة'; }
        }
    };

    // حذف اسم مضاف من لوحة التحكم
    window.deleteAllowedExtraStudent = async function (fbKey, code) {
        if (!fbKey) return;
        if (!confirm(`هل أنت متأكد من حذف الكود ${code} من قائمة الطلبة المضافين؟`)) return;
        const fbDb = getFirebaseDb();
        if (!fbDb) return;
        try {
            await fbDb.ref(`${FB_NODE}/${fbKey}`).remove();
            showManagerAlert(`🗑️ تم حذف الكود <b>${escapeHtml(code)}</b> بنجاح.`, 'warn');
        } catch (err) {
            showManagerAlert('❌ تعذر الحذف: ' + escapeHtml(err && err.message ? err.message : err), 'error');
        }
    };

    window.filterAllowedStudentsList = renderAllowedStudentsList;

    // تصدير دوال التحليل للاختبار إن لزم
    window._parseBulkAllowedText = parseBulkAllowedText;
    window._parseExcelRows = parseExcelRows;
    window._analyzeParsedItems = analyzeParsedItems;

    // تفعيل المزامنة والعرض فور جاهزية الصفحة
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => {
            initFirebaseSync();
            renderAllowedStudentsList();
        });
    } else {
        initFirebaseSync();
        renderAllowedStudentsList();
    }
})();
