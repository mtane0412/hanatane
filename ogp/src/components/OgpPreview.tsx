/**
 * OGPプレビューコンポーネント
 *
 * OGP画像のリアルタイムプレビューを表示し、ダウンロード機能を提供します。
 * html-to-imageライブラリを使用してHTML要素を画像に変換します。
 * デザインは事前生成と同じ `src/og/layout.tsx` を使い、自動生成の画像と見た目を揃えます。
 */

import { Download } from "lucide-react";
import { useRef, useState } from "react";
import { toPng } from "html-to-image";
import { buildOgpElement } from "@/og/layout";
import { layoutTitle } from "@/og/title";
import type { OgpConfig } from "@/types/ogp";
import { getOgpSize } from "@/types/ogp";

interface OgpPreviewProps {
	/** OGP設定 */
	config: OgpConfig;
}

/**
 * OGPプレビューコンポーネント
 *
 * @param props - コンポーネントのプロパティ
 */
export default function OgpPreview({ config }: OgpPreviewProps) {
	// プレビュー要素へのref（画像変換に使用）
	const previewRef = useRef<HTMLDivElement>(null);

	// ダウンロード中の状態管理
	const [isDownloading, setIsDownloading] = useState(false);

	// 設定から画像サイズを取得
	const { width, height } = getOgpSize(config);

	/**
	 * OGP画像をPNGとしてダウンロード
	 */
	const handleDownload = async () => {
		if (!previewRef.current) return;

		setIsDownloading(true);
		try {
			// HTML要素をPNG画像に変換
			const dataUrl = await toPng(previewRef.current, {
				width,
				height,
				pixelRatio: 1, // 設定されたサイズで出力
			});

			// ダウンロードリンクを作成してクリック
			const link = document.createElement("a");
			link.download = `ogp-${Date.now()}.png`;
			link.href = dataUrl;
			link.click();
		} catch (error) {
			console.error("画像のダウンロードに失敗しました:", error);
			alert("画像のダウンロードに失敗しました。もう一度お試しください。");
		} finally {
			setIsDownloading(false);
		}
	};

	// プレビューの最大幅を設定（画面に収まるように）
	const maxPreviewWidth = 600;
	const scale = Math.min(maxPreviewWidth / width, 1);
	const previewWidth = width * scale;
	const previewHeight = height * scale;

	// 改行が多すぎる題は画像に収まらない。入力中に画面ごと落ちないよう、ここで知らせる
	const title = config.articleTitle || "記事タイトル";
	try {
		layoutTitle(title);
	} catch {
		return (
			<p role="alert" className="text-sm text-red-700">
				タイトルが画像に収まりません。改行か文字数を減らしてください。
			</p>
		);
	}

	// 表示用と画像化用の 2 か所に同じ内容を描く
	const renderOgpContent = () =>
		buildOgpElement(
			{ title },
			{
				logo: "/logo.png",
				authorIcon: config.authorIconUrl || "/default_icon512.png",
			},
			height,
		);

	return (
		<div className="space-y-4">
			<h2 className="text-lg font-bold text-gray-900">プレビュー</h2>

			{/* プレビュー表示エリア */}
			<div className="overflow-hidden rounded-lg bg-gray-50 p-4">
				<div className="flex justify-center">
					{/* 縮小表示用ラッパー */}
					<div
						style={{
							width: `${previewWidth}px`,
							height: `${previewHeight}px`,
						}}
					>
						{/* プレビュー用のOGP画像（縮小表示） */}
						<div
							style={{
								width: `${width}px`,
								height: `${height}px`,
								transform: `scale(${scale})`,
								transformOrigin: "top left",
							}}
						>
							{renderOgpContent()}
						</div>
					</div>
				</div>
			</div>

			{/* 画像化用の非表示要素（transform無し） */}
			<div
				style={{
					position: "fixed",
					left: 0,
					top: 0,
					width: `${width}px`,
					height: `${height}px`,
					opacity: 0,
					pointerEvents: "none",
					zIndex: -1,
				}}
			>
				<div
					ref={previewRef}
					style={{ width: `${width}px`, height: `${height}px` }}
				>
					{renderOgpContent()}
				</div>
			</div>

			{/* サイズ情報とダウンロードボタン */}
			<div className="space-y-3">
				<div className="text-center text-sm text-gray-500">
					画像サイズ: {width} x {height}px
				</div>
				<button
					type="button"
					onClick={handleDownload}
					disabled={isDownloading}
					className="flex w-full items-center justify-center gap-2 rounded-lg bg-blue-600 px-6 py-3 text-base font-semibold text-white hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:cursor-not-allowed disabled:opacity-50"
				>
					<Download className="size-5" />
					{isDownloading ? "ダウンロード中..." : "画像をダウンロード"}
				</button>
			</div>
		</div>
	);
}
