// ===== Approvals: shared by the Approvals page and the Dashboard =====
// Pending requests come live from the BOQ (/api/boq/{project}/pending).
// The server doesn't keep decided requests, so decisions come from the activity log:
// every approve/reject is logged with " · requested by <user>" so FINANCE can see
// what happened to the changes they sent.

const APPROVAL_DECISIONS = new Set(['Change Approved', 'Change Rejected']);

function _apFormatNum(n) {
    return (Number(n) || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function approvalWhen(iso) {
    if (!iso) return '';
    let d = new Date(iso);
    if (isNaN(d)) return '';
    return d.toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
}

// "Current" vs "Requested" text for one pending BOQ row
function approvalFieldChanges(item) {
    let current = [], requested = [];
    if (item.pendingQuantity !== null && item.pendingQuantity !== undefined) {
        current.push('Qty ' + (item.quantity ?? 1));
        requested.push('Qty ' + item.pendingQuantity);
    }
    if (item.pendingUnitPrice !== null && item.pendingUnitPrice !== undefined) {
        current.push('Supply ₹' + _apFormatNum(item.unitPrice));
        requested.push('Supply ₹' + _apFormatNum(item.pendingUnitPrice));
    }
    if (item.pendingInstallRate !== null && item.pendingInstallRate !== undefined) {
        current.push('Install ₹' + _apFormatNum(item.installRate));
        requested.push('Install ₹' + _apFormatNum(item.pendingInstallRate));
    }
    return { current, requested };
}

function describeApprovalGroup(group) {
    return group.items.map(item => {
        let { current, requested } = approvalFieldChanges(item);
        let parts = current.map((c, i) => `${c} → ${requested[i]}`);
        return `${item.name}${parts.length ? ' (' + parts.join(', ') + ')' : ''}`;
    }).join('; ');
}

// The text logged for a decision. The requester suffix is what links it back to them.
function approvalLogDetails(category, changes, requestedBy) {
    return `${category || 'BOQ'}: ${changes}${requestedBy ? ' · requested by ' + requestedBy : ''}`;
}

function parseApprovalLog(log) {
    let details = log.details || '';
    let m = details.match(/ · requested by (.+)$/);
    let body = m ? details.slice(0, m.index) : details;
    let colon = body.indexOf(': ');
    return {
        status: log.action === 'Change Approved' ? 'approved' : 'rejected',
        requestedBy: m ? m[1].trim() : null,
        category: colon > 0 ? body.slice(0, colon) : '',
        changes: colon > 0 ? body.slice(colon + 2) : body,
        decidedBy: log.username || '',
        when: log.timestamp
    };
}

// One group per "Send for approval" batch (older requests without a batch id
// fall back to one group per project + category + requester).
function groupPendingItems(items) {
    let groups = {}, order = [];
    items.forEach(item => {
        let key = item.batchId || ('legacy:' + item._projectId + ':' + item.category + ':' + item.requestedBy);
        if (!groups[key]) {
            groups[key] = {
                batchId: item.batchId || null,
                category: item.category,
                requestedBy: item.requestedBy,
                requestedAt: item.requestedAt,
                projectId: item._projectId,
                projectName: item._projectName,
                items: []
            };
            order.push(key);
        }
        groups[key].items.push(item);
    });
    return order.map(k => groups[k]);
}

// Projects the signed-in user can see, each with its pending groups and (optionally)
// decisions from the activity log. Only projects that have something are returned.
//   options.requestedBy: only keep requests/decisions by this user (FINANCE view)
//   options.includeDecisions: also load approved/rejected history
//   options.decisionLimit: max decisions per project (default 20)
async function loadApprovalsByProject(options = {}) {
    let projectsRes;
    try { projectsRes = await authFetch(`${API}/api/projects`); } catch (e) { return null; }
    if (!projectsRes.ok) return null;
    let projects = await projectsRes.json();

    let results = await Promise.all(projects.map(async p => {
        let pendingReq = authFetch(`${API}/api/boq/${p.id}/pending`).then(r => r.ok ? r.json() : []).catch(() => []);
        let logsReq = options.includeDecisions
            ? authFetch(`${API}/api/activity/${p.id}`).then(r => r.ok ? r.json() : []).catch(() => [])
            : Promise.resolve([]);
        let [pending, logs] = await Promise.all([pendingReq, logsReq]);

        pending = pending.map(i => ({ ...i, _projectId: p.id, _projectName: p.name }));
        if (options.requestedBy) pending = pending.filter(i => i.requestedBy === options.requestedBy);

        let decisions = logs
            .filter(l => APPROVAL_DECISIONS.has(l.action))
            .map(parseApprovalLog)
            .filter(d => !options.requestedBy || d.requestedBy === options.requestedBy)
            .sort((a, b) => new Date(b.when) - new Date(a.when))
            .slice(0, options.decisionLimit || 20);

        return { project: p, groups: groupPendingItems(pending), decisions };
    }));

    return results.filter(r => r.groups.length || r.decisions.length);
}

// Approve or reject one group. Returns true only if every request succeeded.
// Whatever did go through is always logged (that log is FINANCE's only record
// of the decision), and a failed log write is reported instead of lost silently.
async function decideApprovalGroup(group, verb) {
    let decided;
    if (group.batchId) {
        let ok = await saveRequest(`${API}/api/boq/batch/${encodeURIComponent(group.batchId)}/${verb}`, 'POST', undefined, false);
        decided = ok ? group.items : [];
    } else {
        // Requests sent before batching: one call per row, so some can succeed and others fail
        let results = await Promise.all(group.items.map(i => saveRequest(`${API}/api/boq/${i.id}/${verb}`, 'POST', undefined, false)));
        decided = group.items.filter((_, idx) => results[idx]);
    }

    if (decided.length) {
        let logged = await logActivity(verb === 'approve' ? 'Change Approved' : 'Change Rejected',
            approvalLogDetails(group.category, describeApprovalGroup({ ...group, items: decided }), group.requestedBy),
            group.projectId);
        if (!logged) {
            showToast(`The change was ${verb === 'approve' ? 'approved' : 'rejected'}, but it couldn't be added to the activity log, so ${group.requestedBy || 'the requester'} won't see it in their history.`, 'warning', 8000);
        }
    }

    if (decided.length < group.items.length) {
        let left = group.items.length - decided.length;
        showToast(decided.length
            ? `${decided.length} of ${group.items.length} changes were ${verb === 'approve' ? 'approved' : 'rejected'}; ${left} didn't go through. Reload and try again.`
            : `Couldn't ${verb} this request. Reload and try again.`, 'error', 7000);
        return false;
    }
    return true;
}

function approvalStatusBadge(status) {
    let map = {
        pending: ['badge-warning', 'Waiting'],
        approved: ['badge-success', 'Approved'],
        rejected: ['badge-danger', 'Rejected']
    };
    let [cls, label] = map[status] || map.pending;
    return `<span class="badge ${cls}">${label}</span>`;
}
