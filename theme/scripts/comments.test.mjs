/**
 * 記事のコメント欄(post.hbs の {{comments}}、assets/css/tokens.css の --comments-accent、
 * assets/js/comments.js)のテスト。
 *
 * コメント欄の中身は Ghost の comments-ui が iframe に描くため、テーマから渡す見出し・アクセント色・スタイルを検証する。
 * JS はブラウザ向けに gulp で連結されるため、jsdom の window を渡して node:vm で実行する。
 */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {JSDOM} from 'jsdom';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');

const COMMENTS_HTML = '<div class="gh-comments"><div id="ghost-comments-root"></div><script data-ghost-comments="https://hanatane.net/" data-accent-color="#ff0000"></script></div>';

/** ページに宣言されている色。渡し間違いに気づけるよう、iframe に渡す色は値をすべて変えてある */
const PAGE_TOKENS = {
    '--comments-accent': '#161716',
    '--ink': '#161716',
    '--ground': '#ffffff',
    '--line': '#dcdedc',
    '--accent': '#0f5c01',
    '--paper': '#fffffe',
    '--paper-ink': '#161717',
    '--ghost-accent-color': '#0f5c00'
};

/**
 * comments.js をページ上で実行する。
 *
 * @param {string} body - ページの body の HTML
 * @returns {{document: Document, changeScheme: (tokens: Record<string, string>) => void}} 実行後のページと、端末の明暗を切り替える関数
 */
function run(body) {
    const declarations = Object.entries(PAGE_TOKENS).map(([name, value]) => `${name}: ${value}`).join('; ');
    const {window} = new JSDOM(`<html style="${declarations}"><body>${body}</body></html>`);
    let listener = () => {};
    window.matchMedia = () => ({addEventListener: (_type, callback) => {
        listener = callback;
    }});
    vm.runInNewContext(read('../assets/js/comments.js'), {
        window,
        document: window.document,
        getComputedStyle: window.getComputedStyle.bind(window)
    });
    return {
        document: window.document,
        changeScheme(tokens) {
            for (const [name, value] of Object.entries(tokens)) {
                window.document.documentElement.style.setProperty(name, value);
            }
            listener();
        }
    };
}

test('記事のコメント欄の見出しは「コメント」にする', () => {
    assert.match(read('../post.hbs'), /\{\{comments title=\(t "Comments"\)\}\}/);
    assert.equal(JSON.parse(read('../locales-local/ja.json')).Comments, 'コメント');
});

test('コメント欄のアクセント色を、端末の明暗に合わせて差し替える', () => {
    const {document, changeScheme} = run(COMMENTS_HTML);
    const script = document.querySelector('[data-ghost-comments]');
    assert.equal(script.dataset.accentColor, '#161716');

    changeScheme({'--comments-accent': '#7b7e7b'});
    assert.equal(script.dataset.accentColor, '#7b7e7b');
});

test('後から出る iframe にもテーマの色を渡し、明暗が変わったら 1 つのスタイルを書き換える', () => {
    const {document, changeScheme} = run(COMMENTS_HTML);
    const frame = document.createElement('iframe');
    frame.setAttribute('srcdoc', '<!DOCTYPE html>');
    document.querySelector('#ghost-comments-root').append(frame);
    frame.dispatchEvent(new document.defaultView.Event('load'));
    const styles = () => [...frame.contentDocument.querySelectorAll('style')].map(style => style.textContent);
    assert.equal(styles().length, 1);
    // スタイルが使う変数は、すべてページの値で渡っている
    const usedTokens = new Set([...styles()[0].matchAll(/var\((--[\w-]+)\)/g)].map(match => match[1]));
    assert.ok(usedTokens.size > 0);
    for (const name of usedTokens) {
        assert.ok(PAGE_TOKENS[name], `${name} がページのトークンに無い`);
        assert.ok(styles()[0].includes(`${name}: ${PAGE_TOKENS[name]};`), `${name} が渡っていない`);
    }

    changeScheme({'--ink': '#eceeec'});
    assert.equal(styles().length, 1);
    assert.match(styles()[0], /--ink: #eceeec;/);
});

test('コメント欄の無いページでは何もしない', () => {
    assert.doesNotThrow(() => run('<main>トップページ</main>'));
});

function luminance(hex) {
    const [r, g, b] = hex.match(/[0-9a-f]{2}/gi).map(x => parseInt(x, 16) / 255).map(x => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

test('スタイルが当たらなくても、暗い画面のアクセント色は、白い文字の地にも暗い地の上の文字にも使える', () => {
    const dark = read('../assets/css/tokens.css').split('@media (prefers-color-scheme: dark)')[1];
    const color = name => dark.match(new RegExp(`--${name}: (#[0-9a-f]{6});`))[1];
    const contrast = (x, y) => (Math.max(luminance(x), luminance(y)) + 0.05) / (Math.min(luminance(x), luminance(y)) + 0.05);
    // 白と暗い地の両方に 4.5 以上を取れる色は無い(両立の上限は約 4.15)ため、4 を下限にする
    assert.ok(contrast(color('comments-accent'), '#ffffff') >= 4, 'ボタンの文字');
    assert.ok(contrast(color('comments-accent'), color('ground')) >= 4, 'リンクの文字');
});
