function authFetch(url, options = {}) {
    let token = sessionStorage.getItem('construct-token');
    options.headers = options.headers || {};
    if (token) {
        options.headers['Authorization'] = 'Bearer ' + token;
    }
    
    startProgress();
    showLoading();
    
    return fetch(url, options).then(response => {
        endProgress();
        hideLoading();
        if (response.status === 401) {
            // Session itself is invalid/expired - back to login.
            sessionStorage.clear();
            window.location.replace('login.html');
        } else if (response.status === 403) {
            // Authenticated, but not allowed to do this (e.g. project not assigned to you).
            // Let the caller's own error handling react to response.ok - don't nuke the session.
            showToast("You don't have access to do that", 'error');
        }
        return response;
    }).catch(err => {
        endProgress();
        hideLoading();
        showToast('Connection error — please check your internet', 'error');
        throw err;
    });
}

// Fetches a file the backend only serves to logged-in users and returns an
// object URL for it. An <iframe>/<img>/new tab can't send the login token by
// itself, so protected files have to come through here. Runs quietly (no
// page-wide loading overlay) because it's used for background loads.
// Throws an Error with .status on failure.
async function fetchFileObjectUrl(url, type) {
    let token = sessionStorage.getItem('construct-token');
    let res;
    try {
        res = await fetch(url, { headers: token ? { 'Authorization': 'Bearer ' + token } : {} });
    } catch (e) {
        let err = new Error('Network error'); err.status = 0; throw err;
    }
    if (res.status === 401) {
        sessionStorage.clear();
        window.location.replace('login.html');
    }
    if (!res.ok) {
        let err = new Error('HTTP ' + res.status); err.status = res.status; throw err;
    }
    let blob = await res.blob();
    if (type && blob.type !== type) blob = new Blob([blob], { type });
    return URL.createObjectURL(blob);
}
