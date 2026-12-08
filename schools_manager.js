// =========================================================================
// إدارة المدارس والأكواد من لوحة التحكم (مزامنة فورية مع Firebase)
// =========================================================================
(function () {
    const FB_NODE = 'schools_extra';
    const LS_KEY = 'schools_extra';
    let _baseSchools = null;
    let _extraSchools = [];
    let _loadedFromFirebase = false;
    let _loadPromise = null;

    function getFirebaseDb() {
        if (typeof db !== 'undefined' && db && typeof db.ref === 'function') return db;
        if (typeof firebase !== 'undefined' && firebase.database) return firebase.database();
        return null;
    }

    function getTargetSchoolArrays() {
        const arrays = [];
        if (typeof SCHOOLS_DB !== 'undefined' && Array.isArray(SCHOOLS_DB)) {
            arrays.push(SCHOOLS_DB);
        }
        if (Array.isArray(window.SCHOOLS_DB) && arrays.indexOf(window.SCHOOLS_DB) === -1) {
            arrays.push(window.SCHOOLS_DB);
        }
        return arrays;
    }

    function captureBaseSchools() {
        if (_baseSchools !== null) return _baseSchools;
        const targets = getTargetSchoolArrays();
        if (targets.length > 0) {
            _baseSchools = targets[0].slice();
        } else {
            _baseSchools = [];
        }
        return _baseSchools;
    }

    function toAsciiDigits(str) {
        return String(str || '').replace(/[٠-٩]/g, d => String(d.charCodeAt(0) - 0x0660));
    }

    function cleanSchoolCode(code) {
        return toAsciiDigits(code).trim().replace(/\s+/g, '').toUpperCase();
    }

    function cleanSchoolName(name) {
        return String(name || '').trim().replace(/\s+/g, ' ');
    }

    function normArabic(str) {
        if (typeof window.normalizeArabicName === 'function') {
            return window.normalizeArabicName(str);
        }
        return String(str || '')
            .trim()
            .replace(/[أإآٱ]/g, 'ا')
            .replace(/ة/g, 'ه')
            .replace(/ى/g, 'ي')
            .replace(/\s+/g, ' ');
    }

    function escapeHtml(str) {
        return String(str || '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    function mergeIntoSchoolArrays() {
        const base = captureBaseSchools();
        const targets = getTargetSchoolArrays();
        const merged = base.concat(_extraSchools.map(s => ({
            code: s.code,
            name: s.name,
            sector: s.sector,
            list: s.list
        })));

        targets.forEach(arr => {
            arr.length = 0;
            for (let i = 0; i < merged.length; i++) {
                arr.push(merged[i]);
            }
        });
        window.SCHOOLS_EXTRA = _extraSchools;
    }

    function refreshDependentUIs() {
        try {
            const adminSector = document.getElementById('admin-student-sector');
            if (adminSector && adminSector.value && typeof adminPopulateSchools === 'function') {
                adminPopulateSchools();
            }
        } catch (_) {}

        try {
            const schoolPage = document.getElementById('school-selection');
            if (schoolPage && schoolPage.classList.contains('active') && typeof populateSchoolSelects === 'function') {
                populateSchoolSelects();
            }
        } catch (_) {}

        try {
            const principalSector = document.getElementById('principal-sector-select');
            const principalSchool = document.getElementById('principal-school-select');
            if (principalSector && principalSector.value && (!principalSchool || !principalSchool.value) && typeof onPrincipalSectorChange === 'function') {
                onPrincipalSectorChange();
            }
        } catch (_) {}
    }

    function applySnapshot(snapshot) {
        const list = [];
        if (snapshot && typeof snapshot.forEach === 'function') {
            snapshot.forEach(child => {
                const val = child.val();
                if (val && val.code && val.name && val.sector) {
                    list.push({
                        code: cleanSchoolCode(val.code),
                        name: cleanSchoolName(val.name),
                        sector: String(val.sector).trim(),
                        list: String(val.list || '1').trim(),
                        addedAt: val.addedAt || '',
                        _fbKey: child.key
                    });
                }
            });
        }
        _extraSchools = list;
        _loadedFromFirebase = true;
        try {
            localStorage.setItem(LS_KEY, JSON.stringify(list));
        } catch (_) {}
        mergeIntoSchoolArrays();
        refreshDependentUIs();
        renderSchoolsList();
    }

    function hydrateFromCache() {
        captureBaseSchools();
        try {
            const cached = JSON.parse(localStorage.getItem(LS_KEY) || '[]');
            if (Array.isArray(cached) && cached.length > 0) {
                _extraSchools = cached;
                mergeIntoSchoolArrays();
            }
        } catch (_) {}
    }

    function initFirebaseSync() {
        hydrateFromCache();
        const fbDb = getFirebaseDb();
        if (!fbDb) return;
        try {
            fbDb.ref(FB_NODE).on('value', (snapshot) => {
                applySnapshot(snapshot);
            }, (err) => {
                console.warn('schools_extra listener warning:', err);
            });
        } catch (e) {
            console.warn('schools_extra init warning:', e);
        }
    }

    window.ensureExtraSchoolsLoaded = async function () {
        if (_loadedFromFirebase) return _extraSchools;
        const fbDb = getFirebaseDb();
        if (!fbDb) return _extraSchools;
        if (!_loadPromise) {
            _loadPromise = fbDb.ref(FB_NODE).once('value')
                .then(snapshot => {
                    applySnapshot(snapshot);
                    return _extraSchools;
                })
                .catch(err => {
                    console.warn('ensureExtraSchoolsLoaded warning:', err);
                    return _extraSchools;
                });
        }
        return _loadPromise;
    };

    function getAllSchools() {
        const targets = getTargetSchoolArrays();
        if (targets.length > 0) return targets[0];
        return captureBaseSchools().concat(_extraSchools);
    }

    function findExistingSchool(code, name, sector) {
        const all = getAllSchools();
        const nc = cleanSchoolCode(code);
        const nn = normArabic(name);
        const ns = String(sector || '').trim();
        let nameMatch = null;

        for (let i = 0; i < all.length; i++) {
            const s = all[i];
            if (!s) continue;
            if (nc && cleanSchoolCode(s.code) === nc) {
                return { type: 'code_exists', existing: s };
            }
            if (nn && ns && String(s.sector || '').trim() === ns && normArabic(s.name) === nn && !nameMatch) {
                nameMatch = s;
            }
        }
        if (nameMatch) {
            return { type: 'name_exists', existing: nameMatch };
        }
        return null;
    }

    function showSchoolsAlert(html, type) {
        const el = document.getElementById('schools-mgr-alert');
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

    // اقتراح كود مدرسة جديد غير مستخدم تلقائياً (A للمدارس الابتدائية، B للمتوسطة والثانوية والإعدادية)
    window.suggestNextSchoolCode = function () {
        const listEl = document.getElementById('schools-mgr-list');
        const codeEl = document.getElementById('schools-mgr-code');
        const listType = listEl ? listEl.value : '1';
        const prefix = listType === '2' ? 'B' : 'A';
        const all = getAllSchools();
        let maxNum = 0;
        const re = new RegExp('^' + prefix + '(\\d+)$');

        all.forEach(s => {
            if (!s || !s.code) return;
            const m = cleanSchoolCode(s.code).match(re);
            if (m) {
                const n = parseInt(m[1], 10);
                if (n > maxNum) maxNum = n;
            }
        });

        const nextCode = prefix + String(maxNum + 1).padStart(3, '0');
        if (codeEl) codeEl.value = nextCode;
        return nextCode;
    };

    window.verifyNewSchool = async function () {
        const sector = (document.getElementById('schools-mgr-sector')?.value || '').trim();
        const code = cleanSchoolCode(document.getElementById('schools-mgr-code')?.value || '');
        const name = cleanSchoolName(document.getElementById('schools-mgr-name')?.value || '');

        if (!sector && !code && !name) {
            showSchoolsAlert('يرجى إدخال القطاع وكود المدرسة واسمها للتحقق.', 'error');
            return;
        }
        if (code && !/^[A-Z0-9-]{2,12}$/.test(code)) {
            showSchoolsAlert('❌ صيغة كود المدرسة غير صالحة (استخدم حروفاً إنجليزية وأرقاماً فقط، مثال: A650 أو B350).', 'error');
            return;
        }

        await window.ensureExtraSchoolsLoaded();
        const dup = findExistingSchool(code, name, sector);
        if (dup) {
            if (dup.type === 'code_exists') {
                showSchoolsAlert(`⚠️ الكود <b>${escapeHtml(code)}</b> مستخدم مسبقاً للمدرسة: <b>${escapeHtml(dup.existing.name)}</b> (قطاع ${escapeHtml(dup.existing.sector)}).`, 'warn');
            } else {
                showSchoolsAlert(`⚠️ المدرسة <b>${escapeHtml(name)}</b> موجودة مسبقاً في قطاع <b>${escapeHtml(sector)}</b> بالكود <b>${escapeHtml(dup.existing.code)}</b>.`, 'warn');
            }
        } else {
            showSchoolsAlert(`✅ غير موجودة سابقاً — يمكن إضافة المدرسة <b>${escapeHtml(name || '(بدون اسم)')}</b> بالكود <b>${escapeHtml(code || '(بدون كود)')}</b> في قطاع <b>${escapeHtml(sector || '(غير محدد)')}</b>.`, 'success');
        }
    };

    window.addNewSchoolFromAdmin = async function () {
        const sectorEl = document.getElementById('schools-mgr-sector');
        const listEl = document.getElementById('schools-mgr-list');
        const codeEl = document.getElementById('schools-mgr-code');
        const nameEl = document.getElementById('schools-mgr-name');
        const btn = document.getElementById('schools-mgr-add-btn');
        if (!sectorEl || !listEl || !codeEl || !nameEl) return;

        const sector = sectorEl.value.trim();
        const listType = listEl.value.trim() || '1';
        const code = cleanSchoolCode(codeEl.value);
        const name = cleanSchoolName(nameEl.value);

        if (!sector || !code || !name) {
            showSchoolsAlert('يرجى اختيار القطاع وإدخال كود المدرسة واسمها.', 'error');
            return;
        }
        if (!/^[A-Z0-9-]{2,12}$/.test(code)) {
            showSchoolsAlert('❌ كود المدرسة يجب أن يحتوي على حروف إنجليزية وأرقام فقط بدون مسافات (مثال: A650 أو B350).', 'error');
            return;
        }

        await window.ensureExtraSchoolsLoaded();
        const dup = findExistingSchool(code, name, sector);
        if (dup) {
            if (dup.type === 'code_exists') {
                showSchoolsAlert(`⚠️ لم تتم الإضافة (مكرر) — الكود <b>${escapeHtml(code)}</b> مستخدم مسبقاً للمدرسة: <b>${escapeHtml(dup.existing.name)}</b> (قطاع ${escapeHtml(dup.existing.sector)}).`, 'warn');
            } else {
                showSchoolsAlert(`⚠️ لم تتم الإضافة (مكرر) — المدرسة <b>${escapeHtml(name)}</b> موجودة مسبقاً في قطاع <b>${escapeHtml(sector)}</b> بالكود <b>${escapeHtml(dup.existing.code)}</b>.`, 'warn');
            }
            return;
        }

        const fbDb = getFirebaseDb();
        if (!fbDb) {
            showSchoolsAlert('تعذر الاتصال بقاعدة البيانات Firebase.', 'error');
            return;
        }

        if (btn) { btn.disabled = true; btn.textContent = '⏳ جاري الحفظ...'; }
        try {
            await fbDb.ref(FB_NODE).push({
                code: code,
                name: name,
                sector: sector,
                list: listType,
                addedAt: new Date().toISOString()
            });
            codeEl.value = '';
            nameEl.value = '';
            const stageLabel = listType === '1' ? 'ابتدائية' : 'متوسطة / ثانوية / إعدادية';
            showSchoolsAlert(`✅ تمت إضافة المدرسة بنجاح وتفعيلها فوراً في التطبيق: <b>${escapeHtml(name)}</b> — الكود <b>${escapeHtml(code)}</b> (قطاع ${escapeHtml(sector)} - ${stageLabel}).`, 'success');
        } catch (err) {
            console.error('addNewSchoolFromAdmin error:', err);
            showSchoolsAlert('❌ تعذر الحفظ في Firebase: ' + escapeHtml(err && err.message ? err.message : err), 'error');
        } finally {
            if (btn) { btn.disabled = false; btn.textContent = '➕ إضافة المدرسة'; }
        }
    };

    window.deleteExtraSchool = async function (fbKey, name, code) {
        if (!fbKey) return;
        if (!confirm(`هل أنت متأكد من حذف المدرسة "${name}" (${code})؟`)) return;
        const fbDb = getFirebaseDb();
        if (!fbDb) return;
        try {
            await fbDb.ref(`${FB_NODE}/${fbKey}`).remove();
            showSchoolsAlert(`🗑️ تم حذف المدرسة <b>${escapeHtml(name)}</b> (${escapeHtml(code)}) بنجاح.`, 'warn');
        } catch (err) {
            showSchoolsAlert('❌ تعذر الحذف: ' + escapeHtml(err && err.message ? err.message : err), 'error');
        }
    };

    function renderSchoolsList() {
        const tbody = document.getElementById('schools-mgr-tbody');
        const extraCountEl = document.getElementById('schools-mgr-extra-count');
        const totalCountEl = document.getElementById('schools-mgr-total-count');
        const searchEl = document.getElementById('schools-mgr-search');
        const searchAllEl = document.getElementById('schools-mgr-search-all');

        const baseList = captureBaseSchools();
        const extraList = _extraSchools;

        if (extraCountEl) extraCountEl.textContent = extraList.length.toLocaleString('en-US');
        if (totalCountEl) totalCountEl.textContent = (baseList.length + extraList.length).toLocaleString('en-US');
        if (!tbody) return;

        const q = (searchEl ? searchEl.value : '').trim();
        const searchAll = Boolean(searchAllEl && searchAllEl.checked);
        const normQ = normArabic(q);
        const normQCode = cleanSchoolCode(q);

        let rowsToShow = [];
        if (searchAll && q.length >= 2) {
            const extraTagged = extraList.slice().reverse().map(x => ({ ...x, _source: 'extra' }));
            const baseTagged = baseList.map(x => ({ ...x, _source: 'base' }));
            rowsToShow = extraTagged.concat(baseTagged).filter(s => {
                return (normQ && (normArabic(s.name).includes(normQ) || normArabic(s.sector).includes(normQ))) ||
                    (normQCode && cleanSchoolCode(s.code).includes(normQCode));
            }).slice(0, 100);
        } else {
            rowsToShow = extraList.slice().reverse().map(x => ({ ...x, _source: 'extra' }));
            if (q) {
                rowsToShow = rowsToShow.filter(s => {
                    return (normQ && (normArabic(s.name).includes(normQ) || normArabic(s.sector).includes(normQ))) ||
                        (normQCode && cleanSchoolCode(s.code).includes(normQCode));
                });
            }
        }

        if (rowsToShow.length === 0) {
            tbody.innerHTML = `<tr><td colspan="6" style="text-align:center; color:#777; padding:1rem;">${
                q ? 'لا توجد مدارس مطابقة للبحث.' : 'لا توجد مدارس مضافة من لوحة التحكم بعد.'
            }</td></tr>`;
            return;
        }

        tbody.innerHTML = rowsToShow.map((s, idx) => {
            const stageLabel = String(s.list) === '1' ? 'ابتدائية' : 'متوسطة/ثانوية/إعدادية';
            const actionCell = s._source === 'extra' && s._fbKey
                ? `<button type="button" class="btn btn-gold" style="padding:0.25rem 0.6rem; font-size:0.8rem; background:#d32f2f; color:#fff;" onclick="window.deleteExtraSchool('${escapeHtml(s._fbKey)}', '${escapeHtml(s.name)}', '${escapeHtml(s.code)}')">🗑️ حذف</button>`
                : `<span style="font-size:0.8rem; color:#666;">القائمة الأساسية</span>`;
            return `<tr>
                <td style="text-align:center;">${idx + 1}</td>
                <td style="direction:ltr; text-align:center; font-weight:bold; color:#0d47a1;">${escapeHtml(s.code)}</td>
                <td>${escapeHtml(s.name)}</td>
                <td style="text-align:center;">${escapeHtml(s.sector)}</td>
                <td style="text-align:center; font-size:0.85rem;">${stageLabel}</td>
                <td style="text-align:center;">${actionCell}</td>
            </tr>`;
        }).join('');
    }

    window.filterSchoolsManagerList = renderSchoolsList;
    window._findExistingSchool = findExistingSchool;

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => {
            initFirebaseSync();
            renderSchoolsList();
        });
    } else {
        initFirebaseSync();
        renderSchoolsList();
    }
})();
