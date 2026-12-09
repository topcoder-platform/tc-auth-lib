/* Transport used by bundled apps and standalone browser clients. Accounts owns the cookies. */
(function (root, create) {
    if (typeof module === 'object' && module.exports) module.exports = create;
    else root.createAccountsConnector = create;
})(typeof window === 'undefined' ? this : window, function createAccountsConnector(url, frameId) {
    const origin = new URL(url, window.location.href).origin;
    const frame = document.createElement('iframe');
    frame.id = frameId;
    frame.title = 'Topcoder Accounts';
    frame.hidden = true;
    let ready = false;
    let pending;

    function readFreshCookie() {
        const token = document.cookie.match(/(?:^|;\s*)tcjwt=([^;]+)/)?.[1];
        if (!token) return;
        try {
            const payload = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
            const { exp } = JSON.parse(atob(payload));
            if (Number.isFinite(exp) && exp * 1000 > Date.now() + 65000) return token;
        } catch (_) { /* Ask Accounts to validate the session. */ }
    }

    frame.addEventListener('load', function () { ready = true; });
    frame.src = url;
    document.body.appendChild(frame);

    return function getFreshToken() {
        const cached = readFreshCookie();
        if (cached) return Promise.resolve(cached);
        if (pending) return pending;
        pending = new Promise(function (resolve, reject) {
            function finish(error, token) {
                clearTimeout(timer);
                frame.removeEventListener('load', send);
                window.removeEventListener('message', receive);
                if (error) reject(error);
                else resolve(token);
            }
            function receive(event) {
                if (event.source !== frame.contentWindow || event.origin !== origin) return;
                if (event.data?.type === 'FAILURE') {
                    const error = new Error('Unable to renew the Accounts session');
                    if (event.data.signedOut) error.name = 'LoginRequiredError';
                    finish(error);
                }
                if (event.data?.type === 'SUCCESS') {
                    const token = readFreshCookie();
                    if (token) finish(null, token);
                    else finish(new Error('Accounts did not set a fresh tcjwt cookie'));
                }
            }
            function send() {
                frame.contentWindow.postMessage({ type: 'REFRESH_TOKEN' }, origin);
            }
            const timer = setTimeout(() => finish(new Error('Accounts session renewal timed out')), 30000);
            window.addEventListener('message', receive);
            if (ready) send();
            else frame.addEventListener('load', send, { once: true });
        }).finally(function () { pending = undefined; });
        return pending;
    };
});
