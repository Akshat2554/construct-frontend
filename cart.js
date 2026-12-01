const API = 'https://construct-backend-production.up.railway.app';

// ===== Current project (per browser tab) =====
// The project lives in sessionStorage, which is private to each tab, so opening a
// second project in another tab can't redirect this tab's saves. localStorage is
// only a fallback so a brand-new tab still opens the last project you used.
function setSelectedProject(id, name) {
    sessionStorage.setItem('selectedProjectId', id);
    sessionStorage.setItem('selectedProjectName', name || '');
    localStorage.setItem('selectedProjectId', id);
    localStorage.setItem('selectedProjectName', name || '');
}
function clearSelectedProject() {
    ['selectedProjectId', 'selectedProjectName'].forEach(k => { sessionStorage.removeItem(k); localStorage.removeItem(k); });
}
function getSelectedProjectName() {
    return sessionStorage.getItem('selectedProjectName') || localStorage.getItem('selectedProjectName');
}
// Fixed when the page loads: everything this page saves goes to the same project.
const _pageProjectId = sessionStorage.getItem('selectedProjectId') || localStorage.getItem('selectedProjectId');
if (_pageProjectId && !sessionStorage.getItem('selectedProjectId')) {
    sessionStorage.setItem('selectedProjectId', _pageProjectId);
    sessionStorage.setItem('selectedProjectName', localStorage.getItem('selectedProjectName') || '');
}
function getProjectId() {
    return _pageProjectId;
}

function getToken() {
    return sessionStorage.getItem('construct-token');
}

function authHeaders() {
    return {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + getToken()
    };
}

// Sends a write and reports failure instead of pretending it worked.
// Returns the Response when it succeeded, or null (after showing an error).
async function saveRequest(url, method, body, failMessage) {
    let response;
    try {
        response = await authFetch(url, {
            method,
            headers: authHeaders(),
            body: body === undefined ? undefined : JSON.stringify(body)
        });
    } catch (e) {
        return null; // authFetch already showed a connection error
    }
    if (!response.ok) {
        // failMessage === false: caller reports failures itself (e.g. one summary after a bulk import)
        if (failMessage !== false && response.status !== 401 && response.status !== 403) {
            showToast(failMessage || "Couldn't save that change. Please try again.", 'error');
        }
        return null;
    }
    return response;
}

// Reads a number typed or imported in any common format: "1,25,000", "₹ 4,500.50", " 12.5 ".
function parseAmount(value) {
    if (typeof value === 'number') return isFinite(value) ? value : NaN;
    let cleaned = String(value == null ? '' : value).replace(/[^\d.\-]/g, '');
    return cleaned === '' ? NaN : parseFloat(cleaned);
}

let _cartCache = null;

async function getCart() {
    if (_cartCache !== null) return _cartCache;
    let projectId = getProjectId();
    if (!projectId) return [];
    let response;
    try {
        response = await authFetch(`${API}/api/boq/${projectId}`, { headers: authHeaders() });
    } catch (e) { return []; }
    if (!response.ok) return [];
    _cartCache = await response.json();
    return _cartCache;
}

function invalidateCartCache() {
    _cartCache = null;
}

function updateCartCountFromCache() {
    let count = _cartCache ? _cartCache.length : 0;
    let badge = document.getElementById('cart-count');
    if (badge) { let changed = badge.dataset.count !== undefined && badge.dataset.count !== String(count); badge.textContent = count; badge.dataset.count = count; if (changed) { badge.classList.remove('bump'); void badge.offsetWidth; badge.classList.add('bump'); } }
}

async function updateCartCount() {
    let cart = await getCart();
    let count = cart.length;
    let badge = document.getElementById('cart-count');
    if (badge) { let changed = badge.dataset.count !== undefined && badge.dataset.count !== String(count); badge.textContent = count; badge.dataset.count = count; if (changed) { badge.classList.remove('bump'); void badge.offsetWidth; badge.classList.add('bump'); } }
}

// ===== Activity Logging =====
// projectIdOverride lets pages that aren't scoped to one "current" project
// (the Dashboard, the cross-project Approvals page) log against the right
// project instead of whatever happens to be in localStorage.
// Writes one activity-log entry. Callers can ignore the result (fire and forget)
// or await it: it resolves true once saved, retrying once on a network/server error.
async function logActivity(action, details, projectIdOverride) {
    let projectId = projectIdOverride || getProjectId();
    if (!projectId) return false;
    let username = sessionStorage.getItem('construct-user') || 'unknown';
    let body = JSON.stringify({
        projectId: parseInt(projectId),
        username,
        action,
        details: details || '',
        timestamp: new Date().toISOString()
    });
    for (let attempt = 0; attempt < 2; attempt++) {
        try {
            let res = await fetch(`${API}/api/activity`, { method: 'POST', headers: authHeaders(), body });
            if (res.ok) return true;
            if (res.status === 401 || res.status === 403) return false;
        } catch (e) { /* network error: retry once */ }
        if (attempt === 0) await new Promise(r => setTimeout(r, 800));
    }
    return false;
}

// ===== Cart Operations =====
async function addToCart(product) {
    let projectId = getProjectId();
    if (!projectId) { showToast('Open a project first, then add products to its BOQ', 'warning'); return; }
    
    let response = await saveRequest(`${API}/api/boq`, 'POST', {
            projectId: parseInt(projectId),
            productId: product.productId,
            name: product.name,
            productNumber: product.productNumber || '',
            supplierName: product.supplierName || '',
            category: product.category || '',
            subcategory: product.subcategory || '',
            unit: product.unit || '',
            unitPrice: product.unitPrice || 0,
            quantity: 1,
            installRate: 0,
            remarks: '',
            roomId: product.roomId || null
    }, `Couldn't add ${product.name} to the BOQ`);
    if (!response) return;
    let saved = await response.json();
    
    if (_cartCache !== null) {
        let existing = _cartCache.find(i => i.productId === saved.productId);
        if (existing) {
            existing.quantity = saved.quantity;
        } else {
            _cartCache.push(saved);
        }
    }
    updateCartCountFromCache();
    logActivity('BOQ Item Added', `Added ${product.name} (${product.category || 'Unknown category'})`);
    showToast(`${product.name} added to BOQ`, 'success');
}

async function removeFromCart(productId, itemId) {
    let cart = await getCart();
    let item = itemId ? cart.find(i => i.id === itemId) : cart.find(i => i.productId === productId);
    if (!item) return;
    let ok = await saveRequest(`${API}/api/boq/${item.id}`, 'DELETE', undefined, `Couldn't remove ${item.name}`);
    if (!ok) return;
    if (_cartCache) _cartCache = _cartCache.filter(i => i.id !== item.id);
    logActivity('BOQ Item Removed', `Removed ${item.name} from ${item.category || 'BOQ'}`);
    updateCartCountFromCache();
}

// All row edits use the BOQ row's own id. productId is null for imported rows and
// repeats when one product is used in several rooms, so it can't identify a row.
async function _saveBoqRow(itemId, changes, failMessage) {
    let cart = await getCart();
    let item = cart.find(i => i.id === itemId);
    if (!item) return null;
    let before = { ...item };
    let ok = await saveRequest(`${API}/api/boq/${item.id}`, 'PUT', { ...item, ...changes }, failMessage);
    if (!ok) return null;
    Object.assign(item, changes);
    return before;
}

async function updateQuantity(itemId, quantity) {
    let qty = parseAmount(quantity);
    if (!(qty >= 0)) { showToast('Enter a quantity of 0 or more', 'error'); return; }
    let before = await _saveBoqRow(itemId, { quantity: qty }, "Couldn't save the quantity");
    if (before) logActivity('Quantity Changed', `${before.name}: ${before.quantity} → ${qty}`);
}

async function updatePrice(itemId, price) {
    let rate = parseAmount(price);
    if (!(rate >= 0)) { showToast('Enter a rate of 0 or more', 'error'); return; }
    let before = await _saveBoqRow(itemId, { unitPrice: rate }, "Couldn't save the supply rate");
    if (before) logActivity('Rate Changed', `${before.name}: ₹${before.unitPrice} → ₹${rate}`);
}

async function updateInstallRate(itemId, installRate) {
    let rate = parseAmount(installRate);
    if (!(rate >= 0)) { showToast('Enter a rate of 0 or more', 'error'); return; }
    let before = await _saveBoqRow(itemId, { installRate: rate }, "Couldn't save the installation rate");
    if (before) logActivity('Install Rate Changed', `${before.name}: ₹${before.installRate} → ₹${rate}`);
}

async function updateBOQItemField(itemId, field, value) {
    await _saveBoqRow(itemId, { [field]: value });
}

async function updateRemarks(itemId, remarks) {
    await _saveBoqRow(itemId, { remarks }, "Couldn't save the remark");
}

async function updateNegotiatedSupply(itemId, amount, quantity) {
    let qty = parseAmount(quantity);
    if (!(qty > 0)) return;
    let newRate = parseAmount(amount) / qty;
    let before = await _saveBoqRow(itemId, { unitPrice: newRate });
    if (before) logActivity('Negotiated Rate Set', `${before.name}: supply rate negotiated to ₹${newRate.toFixed(0)}`);
}

async function updateNegotiatedInstall(itemId, amount, quantity) {
    let qty = parseAmount(quantity);
    if (!(qty > 0)) return;
    let newRate = parseAmount(amount) / qty;
    let before = await _saveBoqRow(itemId, { installRate: newRate });
    if (before) logActivity('Negotiated Install Rate Set', `${before.name}: install rate negotiated to ₹${newRate.toFixed(0)}`);
}

// ===== Confirmed Categories =====
async function getConfirmed() {
    let projectId = getProjectId();
    if (!projectId) return [];
    let response = await fetch(`${API}/api/confirmed-categories/${projectId}`, {
        headers: authHeaders()
    });
    if (!response.ok) return [];
    let items = await response.json();
    return items.map(i => i.categoryName);
}

async function toggleConfirmed(category) {
    let projectId = getProjectId();
    let confirmed = await getConfirmed();
    
    if (confirmed.includes(category)) {
        let response = await authFetch(`${API}/api/confirmed-categories/${projectId}`, { headers: authHeaders() });
        if (!response.ok) return;
        let items = await response.json();
        let item = items.find(i => i.categoryName === category);
        if (item && !(await saveRequest(`${API}/api/confirmed-categories/${item.id}`, 'DELETE', undefined, "Couldn't unconfirm this category"))) return;
        logActivity('Category Unconfirmed', `${category} marked as unconfirmed`);
    } else {
        if (!(await saveRequest(`${API}/api/confirmed-categories`, 'POST', {
            projectId: parseInt(projectId),
            categoryName: category
        }, "Couldn't confirm this category"))) return;
        logActivity('Category Confirmed', `${category} confirmed`);
    }
}

async function isConfirmed(category) {
    let confirmed = await getConfirmed();
    return confirmed.includes(category);
}

// ===== Room Shortlist =====
async function addToRoomShortlist(productId, name, price, unit, roomId) {
    let projectId = getProjectId();
    if (!projectId) return;
    let categoryName = localStorage.getItem('selectedCategoryName') || 'Other';
    
    let response = await saveRequest(`${API}/api/boq`, 'POST', {
        projectId: parseInt(projectId),
        productId: parseInt(productId),
        name,
        unit,
        unitPrice: price,
        quantity: 1,
        installRate: 0,
        remarks: '',
        category: categoryName,
        roomId: parseInt(roomId)
    }, `Couldn't add ${name} to the room`);
    if (!response) return;
    let saved = await response.json().catch(() => null);
    if (saved && _cartCache !== null) _cartCache.push(saved);
    else invalidateCartCache();
    await updateCartCount();
    logActivity('Room Item Added', `${name} added to room shortlist`);
    showToast(`${name} added to room shortlist`, 'success');
}

// ===== Sub Items =====
// Sub-item notes are stored against a "product id". Catalog rows use their real
// product id (one BOQ row per product per project). Imported/custom rows have no
// product, so they use minus their own row id; otherwise every such row would
// share one set of notes.
function subItemKey(item) {
    return item.productId ? item.productId : -item.id;
}

async function getSubItems(key, category) {
    let projectId = getProjectId();
    if (!projectId || !key) return [];
    try {
        let response = await authFetch(`${API}/api/boq-subitems/${projectId}/${key}?category=${encodeURIComponent(category)}`);
        return response.ok ? await response.json() : [];
    } catch (e) { return []; }
}

async function addSubItem(key, encodedCategory) {
    let category = decodeURIComponent(encodedCategory);
    let items = await getSubItems(key, category);
    await saveRequest(`${API}/api/boq-subitems`, 'POST', {
        projectId: parseInt(getProjectId()),
        productId: key,
        category,
        sortOrder: items.length,
        text: ''
    }, "Couldn't add the note");
}

async function updateSubItem(sub, value) {
    await saveRequest(`${API}/api/boq-subitems/${sub.id}`, 'PUT', { ...sub, text: value }, "Couldn't save the note");
}

async function removeSubItem(subId) {
    await saveRequest(`${API}/api/boq-subitems/${subId}`, 'DELETE', undefined, "Couldn't remove the note");
}

// ===== Version History (kept for compatibility) =====
async function createVersion(label, remarks) {
    let projectId = getProjectId();
    if (!projectId) return;
    
    // Log as activity instead of snapshot
    logActivity(label, remarks || '');
    
    // Also save to versions endpoint for backward compatibility
    let cart = await getCart();
    let confirmed = await getConfirmed();
    
    await fetch(`${API}/api/versions`, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
            projectId: parseInt(projectId),
            timestamp: new Date().toISOString(),
            label: label,
            remarks: remarks || '',
            snapshotJson: JSON.stringify({ cart, confirmed })
        })
    });
}