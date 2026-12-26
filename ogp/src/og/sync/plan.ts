/**
 * OGP 画像の事前生成: 対象記事の選定（純粋関数）
 *
 * Ghost Admin API から取得した記事のうち、feature_image が無く og_image か twitter_image が未設定のものを対象にします。
 * デザインを変えたときの作り直しでは、この処理が以前に生成した画像の記事だけを対象にします。
 */

/**
 * Ghost Admin API の記事（本処理で参照するフィールドのみ）
 */
export interface GhostPost {
	id: string;
	slug: string;
	title: string;
	/** 更新時の楽観ロックに使う */
	updated_at: string;
	feature_image: string | null;
	og_image: string | null;
	twitter_image: string | null;
}

/** この処理が生成した画像の URL（ファイル名は run.ts の ogImageFilename。重複時は Ghost が連番を付ける） */
const GENERATED_IMAGE_URL = /\/og-[^/]+\.png$/;

/**
 * feature_image が無く、og_image か twitter_image のどちらかが未設定の記事だけを返す
 *
 * API 側のフィルタと二重になりますが、空文字を null と同様に扱うための防御です。
 */
export function selectPostsNeedingOgImage(posts: GhostPost[]): GhostPost[] {
	return posts.filter(
		(post) => !post.feature_image && (!post.og_image || !post.twitter_image),
	);
}

/**
 * 既に生成済みの画像 URL があれば返す（再生成と二重アップロードを避けるため）
 */
export function existingSocialImage(post: GhostPost): string | null {
	return post.og_image || post.twitter_image || null;
}

/**
 * 以前に自動生成した画像が付いている記事だけを返す（デザインを変えたときの作り直し用）
 *
 * og_image と twitter_image のどちらかに手作りの画像が入っている記事は、上書きしないよう除きます。
 */
export function selectPostsWithGeneratedImage(posts: GhostPost[]): GhostPost[] {
	return posts.filter((post) => {
		const images = [post.og_image, post.twitter_image].filter(Boolean);
		return (
			!post.feature_image &&
			images.length > 0 &&
			images.every((image) => image && GENERATED_IMAGE_URL.test(image))
		);
	});
}
