/**
 * アカウント連携ページ(page-connect.hbs)の動作。
 *
 * 連携 API(membership/ の /connect/api/*)を呼び、連携の状態に合わせてボタンを出し分ける。文言はすべてテンプレートに置き、ここでは表示だけを切り替える。
 */
(function () {
    const PROVIDERS = ['discord', 'twitch'];

    /**
     * 連携 API を呼ぶ。会員の確認には、同じドメインのため自動で送られるログインの Cookie が使われる。
     *
     * @param {string} method
     * @param {string} path - /connect/api に続くパス
     * @returns {Promise<Response>}
     */
    async function callApi(method, path) {
        const response = await window.fetch('/connect/api' + path, {
            method,
            // 他サイトからの呼び出しと区別するため、API が求めるヘッダー
            headers: {'X-Connect-Request': '1'}
        });
        if (!response.ok) {
            throw new Error('連携 API が ' + response.status + ' を返しました');
        }
        return response;
    }

    /**
     * ページを使えるようにする。
     *
     * @param {HTMLElement} root - data-connect を付けた要素
     * @param {(url: string) => void} navigate - 認可画面へ移動する処理
     */
    function init(root, navigate) {
        const buttons = root.querySelectorAll('[data-connect-action]');

        function showResult(result) {
            root.querySelectorAll('[data-connect-result]').forEach(function (message) {
                message.hidden = message.dataset.connectResult !== result;
            });
        }

        function showStatus(provider, linked) {
            const row = root.querySelector('[data-connect-provider="' + provider + '"]');
            row.querySelectorAll('[data-connect-when]').forEach(function (element) {
                element.hidden = (element.dataset.connectWhen === 'linked') !== linked;
            });
        }

        async function loadStatus() {
            const status = await (await callApi('GET', '/status')).json();
            PROVIDERS.forEach(function (provider) {
                showStatus(provider, status[provider]);
            });
        }

        function fail(error) {
            console.error(error);
            showResult('failed');
        }

        async function run(button) {
            const provider = button.closest('[data-connect-provider]').dataset.connectProvider;
            if (button.dataset.connectAction === 'connect') {
                const response = await callApi('POST', '/' + provider + '/start');
                navigate((await response.json()).authorizeUrl);
                return;
            }
            await callApi('DELETE', '/' + provider);
            showStatus(provider, false);
            showResult('disconnected');
        }

        buttons.forEach(function (button) {
            button.addEventListener('click', async function () {
                showResult(null);
                buttons.forEach(function (each) {
                    each.disabled = true;
                });
                try {
                    await run(button);
                } catch (error) {
                    fail(error);
                } finally {
                    buttons.forEach(function (each) {
                        each.disabled = false;
                    });
                }
            });
        });

        const result = new URLSearchParams(window.location.search).get('result');
        if (result) {
            showResult(result);
            window.history.replaceState(null, '', window.location.pathname);
        }
        loadStatus().catch(fail);
    }

    window.HanataneConnect = {init};

    const root = document.querySelector('[data-connect]');
    if (root) {
        init(root, function (url) {
            window.location.assign(url);
        });
    }
})();
