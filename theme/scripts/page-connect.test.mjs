/**
 * page-connect.hbs(slug が connect の固定ページ「アカウント連携」)と assets/js/connect.js のテスト。
 *
 * テンプレートは素の Handlebars で描画し(scripts/page-odai.test.mjs と同じ方式)、描画した HTML を
 * jsdom に入れて connect.js を動かす。連携 API(membership/)と Ghost の本人確認だけを差し替える。
 */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import Handlebars from 'handlebars';
import {JSDOM} from 'jsdom';

const template = readFileSync(new URL('../page-connect.hbs', import.meta.url), 'utf8');
const script = readFileSync(new URL('../assets/js/connect.js', import.meta.url), 'utf8');
const translations = JSON.parse(readFileSync(new URL('../locales-local/ja.json', import.meta.url), 'utf8'));

/**
 * テンプレートを描画する。
 *
 * @param {object|null} member - ログイン中の会員。未ログインなら null
 * @returns {string} 描画結果
 */
function render(member) {
    const hbs = Handlebars.create();
    hbs.registerPartial('feature-image', '');
    hbs.registerHelper('match', function (value, options) {
        return value ? options.fn(this) : options.inverse(this);
    });
    hbs.registerHelper('t', (key) => {
        assert.ok(translations[key], `翻訳がありません: ${key}`);
        return translations[key];
    });
    hbs.registerHelper('post_class', () => 'post page');
    hbs.registerHelper('content', () => new Handlebars.SafeString('<p>連携の説明</p>'));
    return hbs.compile(template)(
        {post: {title: 'アカウント連携'}},
        {data: {member, page: {show_title_and_feature_image: true}}}
    );
}

/**
 * ログイン中の会員としてページを開き、connect.js を動かす。
 *
 * @param {object} options
 * @param {string} [options.query] - URL のクエリ(認可画面から戻ってきたときの結果)
 * @param {object} [options.responses] - 「メソッド パス」ごとの応答。既定では未連携の会員
 */
async function open({query = '', responses = {}} = {}) {
    const dom = new JSDOM('', {url: `https://hanatane.test/connect/${query}`});
    const requests = [];
    const visited = [];
    const allResponses = {
        'GET /connect/api/status': () => Response.json({twitch: false, discord: false}),
        ...responses
    };
    const {window} = dom;
    window.fetch = async (path, init = {}) => {
        const key = `${init.method || 'GET'} ${path}`;
        requests.push({key, headers: init.headers});
        return allResponses[key]();
    };
    vm.runInNewContext(script, {window, document: window.document, URLSearchParams, console: {error() {}}});
    // スクリプトは読み込み時に自動で動き出す。移動先を差し替えるため、読み込んだ後に描画して自分で動かす
    window.document.body.innerHTML = render({name: '山田太郎'});
    const root = window.document.querySelector('[data-connect]');
    window.HanataneConnect.init(root, url => visited.push(url));
    const settle = () => new Promise(resolve => setTimeout(resolve, 10));
    await settle();
    const row = provider => root.querySelector(`[data-connect-provider="${provider}"]`);
    return {
        window,
        requests,
        visited,
        /** 見えている結果の文言 */
        messages: () => [...root.querySelectorAll('[data-connect-result]:not([hidden])')].map(el => el.textContent.trim()),
        /** 見えているボタンの文言 */
        buttons: provider => [...row(provider).querySelectorAll('button:not([hidden])')].map(el => el.textContent.trim()),
        /** 見えている説明 */
        note: provider => [...row(provider).querySelectorAll('.gh-connect-note:not([hidden])')].map(el => el.textContent.trim()).join(''),
        click: async (provider) => {
            row(provider).querySelector('button:not([hidden])').click();
            await settle();
        }
    };
}

test('未ログインの人には、ログインと登録の案内だけを出す', () => {
    const html = render(null);
    assert.ok(html.includes('連携の説明'), html);
    assert.ok(html.includes('data-portal="signin"'), html);
    assert.ok(html.includes('data-portal="signup/free"'), html);
    assert.ok(!html.includes('data-connect-provider'), html);
});

test('未ログインの人には登録を先に勧め、未登録だとログインのメールが届かないことを伝える', () => {
    const {document} = new JSDOM(render(null)).window;
    // Ghost は、未登録のメールアドレスで「ログイン」しても、メールを送らずに送信済みと表示する
    const [first, second] = document.querySelectorAll('.gh-connect-signin a');
    assert.equal(first.dataset.portal, 'signup/free');
    assert.ok(first.classList.contains('gh-button'));
    assert.equal(second.dataset.portal, 'signin');
    assert.ok(!second.classList.contains('gh-button'));
    assert.match(document.querySelector('.gh-connect').textContent, /登録していないメールアドレスには、ログイン用のメールが届きません/);
});

test('未連携のサービスには「連携する」、連携済みのサービスには「連携を外す」を出す', async () => {
    const page = await open({
        responses: {'GET /connect/api/status': () => Response.json({twitch: true, discord: false})}
    });
    assert.deepEqual(page.buttons('twitch'), ['連携を外す']);
    assert.deepEqual(page.buttons('discord'), ['連携する']);
    assert.equal(page.note('twitch'), '連携済みです。');
    assert.notEqual(page.note('discord'), '連携済みです。');
    assert.deepEqual(page.messages(), []);
    // API は、このヘッダーが無い呼び出し(他サイトからのもの)を断る
    assert.equal(page.requests[0].headers['X-Connect-Request'], '1');
});

test('「連携する」を押すと認可画面へ移動する', async () => {
    const page = await open({
        responses: {'POST /connect/api/discord/start': () => Response.json({authorizeUrl: 'https://discord.com/oauth2/authorize?state=1'})}
    });
    await page.click('discord');
    assert.deepEqual(page.visited, ['https://discord.com/oauth2/authorize?state=1']);
});

test('「連携を外す」を押すと解除し、ボタンが「連携する」に戻る', async () => {
    let statusRequests = 0;
    const page = await open({
        responses: {
            // 解除の後に状態を取得できなくても、解除に成功したことは正しく伝える
            'GET /connect/api/status': () => {
                statusRequests += 1;
                return statusRequests === 1
                    ? Response.json({twitch: true, discord: true})
                    : new Response('{}', {status: 500});
            },
            'DELETE /connect/api/twitch': () => new Response(null, {status: 204})
        }
    });
    await page.click('twitch');
    assert.deepEqual(page.buttons('twitch'), ['連携する']);
    assert.deepEqual(page.buttons('discord'), ['連携を外す']);
    assert.deepEqual(page.messages(), ['連携を外しました。']);
});

test('認可画面から戻ってきたら結果を伝え、再読み込みで繰り返さないよう URL から消す', async () => {
    const page = await open({query: '?provider=twitch&result=linked'});
    assert.deepEqual(page.messages(), ['連携しました。']);
    assert.equal(page.window.location.href, 'https://hanatane.test/connect/');
});

for (const result of ['used-by-another-member', 'another-account-linked', 'cancelled', 'failed']) {
    test(`API が返す結果 ${result} に対応する文言がある`, async () => {
        const page = await open({query: `?provider=twitch&result=${result}`});
        assert.equal(page.messages().length, 1);
    });
}

test('処理に失敗したら伝え、もう一度押せるようにする', async () => {
    const page = await open({
        responses: {'POST /connect/api/twitch/start': () => new Response('{}', {status: 500})}
    });
    await page.click('twitch');
    assert.deepEqual(page.visited, []);
    assert.equal(page.messages().length, 1);
    assert.deepEqual(page.buttons('twitch'), ['連携する']);
    assert.equal(page.window.document.querySelector('[data-connect-provider="twitch"] button:not([hidden])').disabled, false);
});

test('連携の状態を取得できなければ、押しても動かないボタンは出さない', async () => {
    const page = await open({
        responses: {'GET /connect/api/status': () => new Response('{}', {status: 401})}
    });
    assert.deepEqual(page.buttons('twitch'), []);
    assert.equal(page.messages().length, 1);
});
