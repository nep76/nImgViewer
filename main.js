/** @import * as Types from "./types.js" */
/** @import * as WorkspaceTypes from "./Workspace.js" */

import Workspace from "./Workspace.js";
import PicView from "./PicView.js";
import ToastNotif from "./ToastNotif.js";
import MessageDialog from "./MessageDialog.js";

customElements.define( "toast-notif", ToastNotif );

const mAppName         = "nImgViewer";
const mDirPickerParams = [ `${mAppName}-read`, "pictures" ];

/** @type {PicView} */
const mPicView = new PicView();
let mNotif;
/** @type {MessageDialog} */
const mDialog = new MessageDialog();

/** @type {Types.ScrollAnchor} */
const mScrollAnchor = {
	image: null,
	ratioTop: 0,
	sampleX: 0,
	initX  : 0,
	avail: true,

	restore: {
		image   : null,
		ratioTop: 0
	}
};

/** @type {Types.WorkspaceStore} */
let mWorkspaceStore;
/** @type {Workspace} */
let mWorkspace;

const mHook = new WeakMap();
const mPicViewCache = new Map();

let mDraftOrder = [];
let mDragSrcGid = null;

function cleanupLocalStorage()
{
	localStorage.removeItem( "clear-db" );
	localStorage.removeItem( "dir-order" );
	localStorage.removeItem( "scroll-pos" );
}

function setLocalStorage( id, data )
{
	switch( id ){
		case "theme":
			localStorage.setItem( id, ( parseInt( data, 10 ) || 0 ) % 3 );
			break;
		case "policy-ok":
			localStorage.setItem( id, data ? 1 : 0 );
			break;
		case "last-workspace":
			localStorage.setItem( id, data );
			break;
		case "workspaces":
			if( data !== null && typeof data === "object" && ! Array.isArray( data ) ){
				localStorage.setItem( id, JSON.stringify( data ) );
			} else{
				throw new Error( `Invalid argument: ${data}` );
			}
			break;
		case "workspace-sort":
			{
				const [ sort, ws ] = data;
				if( sort === null ){
					localStorage.removeItem( `${ws}:sort` );
				} else if( ws && Array.isArray( sort ) ){
					localStorage.setItem( `${ws}:sort`, JSON.stringify( sort ) );
				} else{
					throw new Error( `Invalid arguments: ${ws}, ${sort}` );
				}
			}
			break;
		default:
			throw new Error( `Invalid localStorage Id: ${id}` );
	}
}

function getLocalStorage( id, params )
{
	let v;
	
	if( ! params ) v = localStorage.getItem( id );

	switch( id ){
		case "theme":
			return parseInt( v, 10 ) || 0;
		case "policy-ok":
		case "last-workspace":
			return v;
		case "workspaces":
			if( v ){
				const ws = JSON.parse( v );
				if( typeof ws === "object" && ! Array.isArray( ws ) ){
					return ws;
				} else{
					console.error( "workspaces is not object" );
				}
			}
			return {};
		case "workspace-sort":
			v = localStorage.getItem( `${params}:sort` );
			if( v ){
				const order = JSON.parse( v );
				if( Array.isArray( order ) || ! params ){
					return order;
				} else{
					console.error( "data is not array." );
				}
			}
			return [];
		default:
			throw new Error( `Invalid localStorage Id: ${id}` );
	}
}


function compare_dir_name( a, b, asc = true )
{
	const dirs   = mWorkspace.getDirs();
	const name_a = dirs[a]?.dirHandle.name ?? "";
	const name_b = dirs[b]?.dirHandle.name ?? "";
	return asc
		? name_a.localeCompare( name_b, undefined, { numeric: true } )
		: name_b.localeCompare( name_a, undefined, { numeric: true } );
}

function update_scroll_anchor()
{
	if( mScrollAnchor.restore.image ){
		const is_fallback_required = ( image, rect_ptr ) => {
			if( ! image || image !== mScrollAnchor.restore.image ) return false;

			const rect = image.getBoundingClientRect();
			if( rect_ptr ) rect_ptr.rect = rect;

			if( rect.bottom > 0 && rect.top < window.innerHeight ){
				mScrollAnchor.restore.image = null;
				return false;
			}
			return true;
		};

		if( is_fallback_required( mScrollAnchor.restore.image ) ){
			const image = mScrollAnchor.restore.image;
			const ratio = mScrollAnchor.restore.ratioTop;
			requestAnimationFrame( () => {
				if( is_fallback_required( image ) ) requestAnimationFrame( () => {
					const r = {};
					if( is_fallback_required( image, r ) && image.isConnected && mScrollAnchor.avail ){
						window.scrollBy( 0, r.rect.top + r.rect.height * ratio );
					}
					mScrollAnchor.restore.image = null;
				} );
			} );
		}
	} else{
		if( ! mScrollAnchor.avail ) return;

		for( let i = 0; i < 5; i++ ){
			const elems = document.elementsFromPoint( mScrollAnchor.sampleX + 5 * i, 5 * i );

			mScrollAnchor.image = elems.find( ( e ) => e.tagName === "IMG" );

			if( mScrollAnchor.image ){
				const rect = mScrollAnchor.image.getBoundingClientRect();
				mScrollAnchor.ratioTop = Math.min( Math.max( -rect.top / rect.height, 0 ), 1 );
				break;
			} else{
				mScrollAnchor.sampleX = mScrollAnchor.initX;
			}
		}
	}
}

async function request_permission( message, dirs )
{
	let r = true;
	let denied_dirs = await mWorkspace.checkPermissionAsync( dirs );
	while( denied_dirs.length ){
		r = await mDialog.confirmAsync(
			[ message, `あと ${denied_dirs.length} フォルダ` ],
			"alert", 
			{
				handler: async () => {
					denied_dirs = await mWorkspace.requestPermissionAsync( denied_dirs );
					return true;
				}
			} 
		);
		if( ! r ) break;
	}
	return r;
}

async function render_multipick_list( rootdir )
{
	if( ! rootdir ) return;

	const multipick_dialog = new MessageDialog( "multipick-modal", document.getElementById( "multipick-modal" ) );
	const multipick_list   = document.getElementById( "multipick-list" );
	const multipick_dirs   = [];
	const target_dirs      = [];

	const fragment = document.createDocumentFragment();

	let index = 0;
	for await ( const dir_entry of rootdir.entries() ){
		if( dir_entry[1].kind !== "directory" ) continue;
		
		const entry = [
			document.createElement( "li" ),
			document.createElement( "label" ),
			document.createElement( "input" ),
			document.createTextNode( dir_entry[0] ),
		];
		entry[1].className = "checkbox-toggle";

		entry[2].type = "checkbox";
		entry[2].dataset.multipickIndex = index++;
		
		entry[0].appendChild( entry[1] );
		entry[1].append( entry[2], entry[3] );

		fragment.appendChild( entry[0] );

		multipick_dirs.push( dir_entry[1] );
	}
	multipick_list.replaceChildren( fragment );

	if( ! multipick_dirs.length ){
		mDialog.messageAsync(
			[
				"指定された場所に追加できるフォルダが見つかりません。",
				"特定のフォルダを追加する場合は「フォルダを追加」を使用してください。"
			].join( "\n" ),
			"alert"
		);
		return;
	} else if( ! await multipick_dialog.confirmAsync() ){
		return;
	}

	const targets = multipick_list.querySelectorAll( 'input[type="checkbox"]:checked' );
	for( const target of targets ){
		const di = parseInt( target.dataset.multipickIndex, 10 );
		target_dirs.push( { dirHandle: multipick_dirs[di], gid: crypto.randomUUID() } );
	}
	if( ! await request_permission( "フォルダへのアクセス許可が必要です。", target_dirs ) ){
		return;
	}
	await mWorkspace.addsAsync( target_dirs );
}

function render_sort_list( focus_gid = null, focus_direction = null )
{
	const sort_list = document.getElementById( "sort-list" );
	const has_dirs  = mDraftOrder.length > 0;
	const can_sort  = mDraftOrder.length > 1;

	sort_list.hidden = ! has_dirs;

	document.getElementById( "sort-name-asc" ).disabled  = ! can_sort;
	document.getElementById( "sort-name-desc" ).disabled = ! can_sort;
	document.getElementById( "sort-reverse" ).disabled   = ! can_sort;
	document.getElementById( "sort-ok" ).disabled        = ! has_dirs;

	const fragment = document.createDocumentFragment();
	let focus_target = null;

	const dirs = mWorkspace.getDirs();
	mDraftOrder.forEach( ( gid, index ) => {
		const dir = dirs[gid];
		if( ! dir ) return;

		const g_info = mWorkspace.getGroupInfo( gid );

		const li = document.createElement( "li" );
		li.className = "sort-item";
		li.draggable = true;
		li.dataset.groupId = gid;

		const entry = [
			document.createElement( "span" ),
			document.createElement( "span" ),
			document.createElement( "span" ),
			document.createElement( "span" ),
			document.createElement( "div" )
		];

		entry[0].className = "sort-handle";
		entry[0].setAttribute( "aria-hidden", "true" );
		entry[0].textContent = "⋮⋮";

		entry[1].className = "sort-order";
		entry[1].textContent = String( index + 1 );

		entry[2].className = "sort-name";
		entry[2].textContent = dir.dirHandle.name;
		entry[2].title = dir.dirHandle.name;

		entry[3].className = "sort-count";
		entry[3].textContent = g_info ? `${g_info.entries ?? 0} 枚` : "未読込";

		entry[4].className = "sort-move-group";
		li.append( ...entry );

		const up_button   = document.createElement( "button" );
		const down_button = document.createElement( "button" );
		entry[4].append( up_button, down_button );

		up_button.type = "button";
		up_button.className = "sort-move-button";
		up_button.textContent = "▲";
		up_button.title = "上へ移動";
		up_button.setAttribute( "aria-label", `${dir.dirHandle.name} を上へ移動` );
		up_button.disabled = ( index === 0 );

		down_button.type = "button";
		down_button.className = "sort-move-button";
		down_button.textContent = "▼";
		down_button.title = "下へ移動";
		down_button.setAttribute( "aria-label", `${dir.dirHandle.name} を下へ移動` );
		down_button.disabled = ( index === mDraftOrder.length - 1 );

		up_button.addEventListener( "click", () => {
			[ mDraftOrder[index - 1], mDraftOrder[index] ] = [ mDraftOrder[index], mDraftOrder[index - 1] ];
			render_sort_list( gid, "up" );
		} );

		down_button.addEventListener( "click", () => {
			[ mDraftOrder[index], mDraftOrder[index + 1] ] = [ mDraftOrder[index + 1], mDraftOrder[index] ];
			render_sort_list( gid, "down" );
		} );

		li.addEventListener( "dragstart", ( e ) => {
			if( e.target.closest( "button" ) ){
				e.preventDefault();
				return;
			}
			mDragSrcGid = gid;
			e.currentTarget.classList.add( "dragging" );
			e.dataTransfer.effectAllowed = "move";
			e.dataTransfer.setData( "text/plain", gid );
		} );

		li.addEventListener( "dragover", ( e ) => {
			if( ! mDragSrcGid || mDragSrcGid === gid ) return;
			e.preventDefault();
			e.dataTransfer.dropEffect = "move";

			const rect = e.currentTarget.getBoundingClientRect();
			const insert_after = ( e.clientY >= rect.top + rect.height / 2 );

			e.currentTarget.classList.remove( "drag-over-top", "drag-over-bottom" );
			e.currentTarget.classList.add( insert_after ? "drag-over-bottom" : "drag-over-top" );
		} );

		li.addEventListener( "dragleave", ( e ) => {
			if( ! e.currentTarget.contains( e.relatedTarget ) ){
				e.currentTarget.classList.remove( "drag-over-top", "drag-over-bottom" );
			}
		} );

		li.addEventListener( "drop", ( e ) => {
			if( ! mDragSrcGid || mDragSrcGid === gid ) return;
			e.preventDefault();
			e.currentTarget.classList.remove( "drag-over-top", "drag-over-bottom" );

			const from_idx = mDraftOrder.indexOf( mDragSrcGid );
			if( from_idx === -1 ){
				mDragSrcGid = null;
				return;
			}

			const [ moved ] = mDraftOrder.splice( from_idx, 1 );
			let to_idx = mDraftOrder.indexOf( gid );
			if( to_idx === -1 ){
				mDragSrcGid = null;
				return;
			}

			const rect = e.currentTarget.getBoundingClientRect();
			const insert_after = ( e.clientY >= rect.top + rect.height / 2 );
			if( insert_after ) to_idx++;

			mDraftOrder.splice( to_idx, 0, moved );
		} );

		li.addEventListener( "dragend", ( e ) => {
			e.currentTarget.classList.remove( "dragging" );
			if( mDragSrcGid ){
				mDragSrcGid = null;
				render_sort_list();
			}
		} );

		if( focus_gid === gid ){
			if( focus_direction === "up" ){
				focus_target = up_button.disabled ? down_button : up_button;
			} else if( focus_direction === "down" ){
				focus_target = down_button.disabled ? up_button : down_button;
			}
		}

		fragment.appendChild( li );
	} );

	sort_list.replaceChildren( fragment );
	if( focus_target ) focus_target.focus();
}

function lock_workspace_ui( lock )
{
	const elems = document.querySelectorAll( "[data-ws-required]" );
	for( const e of elems ){
		e.inert    = lock;
		e.disabled = lock;
	}
}

function create_workspace( name, id = null )
{
	const ws = id ?? `${mAppName}-${crypto.randomUUID()}`;

	if( typeof name !== "string" || name === "" ){
		return null;
	}

	mWorkspaceStore[ws] = {
		pending: true,

		id  : id,
		name: name,
	};
	setLocalStorage( "workspaces", mWorkspaceStore );
	
	return ws;
}

function update_status()
{
	const cnt = mWorkspace.getImagesCount();
	document.getElementById( "status" ).textContent = `${cnt} 枚`;
	document.getElementById( "empty" ).hidden = ( cnt !== 0 );
}

function apply_theme( theme )
{
	const theme_button = document.getElementById( "theme" );

	theme_button.classList.remove( "theme-auto", "theme-light", "theme-dark" );
	switch( theme ){
		case 0: // auto
			theme_button.title = "テーマ：自動"
			theme_button.classList.add( "theme-auto" );
			delete document.documentElement.dataset.theme;
			break;
		case 1: // light
			theme_button.title = "テーマ：ライト";
			theme_button.classList.add( "theme-light" );
			document.documentElement.dataset.theme = "light";
			break;
		case 2: // dark
			theme_button.title = "テーマ：ダーク";
			theme_button.classList.add( "theme-dark" );
			document.documentElement.dataset.theme = "dark";
			break;
		default:
			console.error( "Invalid theme id" );
			return false;
	}
	theme_button.textContent = theme_button.title;	
	return true;
}

async function prepare_picview_async( img )
{
	if( ! img ) throw new Error( `prepare_picview_async failed: ${img}` );

	const [ prev, next ] = [ img.previousElementSibling, img.nextElementSibling ];

	if( mPicViewCache.has( img ) ){
		const cache = mPicViewCache.get( img );
		mPicViewCache.delete( img );
		mPicViewCache.set( img, cache );
	} else{
		if( mPicViewCache.size >= 8 ){
			const rm_key = mPicViewCache.keys().next().value;
			URL.revokeObjectURL( mPicViewCache.get( rm_key ) );
			mPicViewCache.delete( rm_key );
		}
		await img.imageTileObj.getFileObjAsync();
		mPicViewCache.set( img, URL.createObjectURL( img.imageTileObj.fileObj ) );
	}

	mPicView.user.curImage  = img;
	mPicView.user.prevImage = prev;
	mPicView.user.nextImage = next;
}

async function confirm_workspace_name( expl )
{
	const p = document.createElement( "p" );
	const input_name = document.createElement( "input" );
	input_name.type ="text";
	input_name.autofocus = true;

	p.appendChild( input_name );

	let name;
	const r = await mDialog.confirmAsync( [ expl, "ワークスペース名", p ], "", {
			handler: () => {
				name = input_name.value.trim();
				return name.length === 0 ? undefined : true;
			},
			focus: "none",
			enterToConfirm: true
		}
	);

	if( r ){
	    if( name.length > 32 ){
			await mDialog.messageAsync( `ワークスペース名が長すぎます: ${name.length} / 32` );
			return null;
   		}

		// biome-ignore lint/suspicious/noControlCharactersInRegex: 入力のチェック
		if( /[\u0000-\u001F\u007F]/.test( name ) ){
			await mDialog.messageAsync( `ワークスペース名に使用できない文字が含まれています。`)
			return null;
		}

		return name;
	} else{
		return undefined;
	}
}

document.getElementById( "app-name" ).addEventListener( "click", () => {
	document.getElementById( "policy-modal" ).showModal();
} );

document.getElementById( "policy-ok" ).addEventListener( "click", () => {
	document.getElementById( "policy-modal" ).close();
	setLocalStorage( "policy-ok", true );
} );

document.getElementById( "add-single" ).addEventListener( "click", async () => {
	await mWorkspace.addAsync( await mWorkspace.getDirByFilePickerAsync( ...mDirPickerParams ) );
} );

document.getElementById( "add-multi" ).addEventListener( "click", async () => {
	await render_multipick_list( await mWorkspace.getDirByFilePickerAsync( ...mDirPickerParams ) );
} );

document.getElementById( "reset" ).addEventListener( "click", async () => {
	const r = await mDialog.confirmAsync( [
			"すべての設定とワークスペースを初期化します。",
			"この操作は取り消せません。",
			"",
			"表示がおかしい場合は再構築を選択してください。"
		].join( "\n" ),
		"alert",
		{
			handler: async () => {
				await close_workspace();

				const db_list = await indexedDB.databases();
				for( const db of db_list ){
					await new Promise( ( resolve, reject ) => {
						const req = indexedDB.deleteDatabase( db.name );

						req.onsuccess = resolve;
						req.onerror   = () => reject( req.error );
						req.onblocked = () => reject( new Error( "Failed to delete db: Blocked" ) );
					} );
				}
				localStorage.clear();
				mWorkspaceStore = {};
				mNotif.show( "すべての設定が削除されました。" );
				return true;
			}
		}
	).catch( ( e ) => {
		mDialog.messageAsync( [
			"設定の削除に失敗しました。",
			"",
			e.stack || `${e.name}: ${e.message}`
		].join( "\n" ), "alert" );

		return false;
	} );

	if( r ){
		await mDialog.messageAsync( [
				"すべての設定が削除されました。",
				"",
				"アプリケーションを今後使用しない場合は、このままタブまたはウィンドウを閉じてください。",
				"OKボタンを押すか、ページを再読み込み、または再アクセスすると、初期データが作成されます。"
			].join( "\n" ), "alert" );

		await open_workspace();
	}
} );

document.getElementById( "workspace-rebuild" ).addEventListener( "click", async () => {
	const r = await mDialog.confirmAsync( [
		"ワークスペースの再構築を行うと画像のサムネイルを再作成します。",
		"これには時間がかかる場合があります。"
	].join( "\n" ), "alert" );

	if( r ){
		await close_workspace( true );
		await open_workspace( mWorkspace.id )
	}
} );

document.getElementById( "sort" ).addEventListener( "click", async () => {
	mDraftOrder = [ ...mWorkspace.getOrder() ];
	render_sort_list();
	document.getElementById( "sort-modal" ).showModal();
} );

document.getElementById( "sort-name-asc" ).addEventListener( "click", () => {
	mDraftOrder.sort( ( a, b ) => compare_dir_name( a, b, true ) );
	render_sort_list();
} );

document.getElementById( "sort-name-desc" ).addEventListener( "click", () => {
	mDraftOrder.sort( ( a, b ) => compare_dir_name( a, b, false ) );
	render_sort_list();
} );

document.getElementById( "sort-reverse" ).addEventListener( "click", () => {
	mDraftOrder.reverse();
	render_sort_list();
} );

document.getElementById( "sort-ok" ).addEventListener( "click", async () => {
	const ok_button     = document.getElementById( "sort-ok" );
	const cancel_button = document.getElementById( "sort-cancel" );

	ok_button.disabled     = true;
	cancel_button.disabled = true;

	try{		
		mNotif.show( "フォルダ表示順を並び変えています..." );

		await mWorkspace.orderAsync( mDraftOrder );
		await mWorkspace.reCalcTilingAsync();
		setLocalStorage( "workspace-sort", [ mWorkspace.getOrder(), mWorkspace.id ] );

		if( mWorkspace.isTilingAsync() ){
			mDialog.messageAsync( [
				"画像配置中に並び替えを行ったため",
				"一時的にギャラリー内に画像が表示されない場合があります。",
				"",
				"読み込みまでしばらくお待ちください..."
			].join( "\n" ), "alert" );
		}
	} finally{
		ok_button.disabled     = false;
		cancel_button.disabled = false;
	}
} );

document.getElementById( "theme" ).addEventListener( "click", () => {
	const next_theme = ( getLocalStorage( "theme" ) + 1 ) % 3;
	if( apply_theme( next_theme ) ) setLocalStorage( "theme", next_theme );
} );

document.getElementById( "workspace-rename" ).addEventListener( "click", async ( e ) => {
	const self = e.currentTarget;

	const name = await confirm_workspace_name();
	if( name === null ){
		self.click();
		return;
	} else if( name === undefined ){
		return;
	}
		
	mWorkspace.setName( name );
} );

document.getElementById( "workspace-create" ).addEventListener( "click", async ( e ) => {
	const self = e.currentTarget;

	const name = await confirm_workspace_name();
	if( name === null ){
		self.click();
		return;
	} else if( name === undefined ){
		return;
	}

	const ws = create_workspace( name );
	if( ws ){
		await close_workspace();
		await open_workspace( ws );	
	}
} );

document.getElementById( "workspace-remove" ).addEventListener( "click", async () => {
	const r = await mDialog.confirmAsync( `${mWorkspace.name} ワークスペースを削除しようとしています。`, "alert" );

	if( r ){
		delete mWorkspaceStore[mWorkspace.id]

		await close_workspace();
		await mWorkspace.clearDatabaseAsync();

		setLocalStorage( "workspaces", mWorkspaceStore );
		setLocalStorage( "workspace-sort", [ null, mWorkspace.id ] );

		const ws = ( Object.keys( mWorkspaceStore ) )[0];
		setLocalStorage( "last-workspace", ws ?? "" );
		await open_workspace( ws );
	}
} );

function resize_observer()
 {
	let prev_width;
	let promise;
	let abort; 

	return async ( entries ) => {
		for( const e of entries ){
			if( e.target !== mWorkspace.getRootElement() || e.contentRect.width === prev_width )
				continue;

			abort?.abort();
			abort = new AbortController();

			mScrollAnchor.avail = false;

			( async () => {
				const a = abort;
				const p = promise;
				const width = e.contentRect.width;
			
				await p;
				if( a.signal.aborted ) return;

				promise = mWorkspace.reCalcTilingAsync( width, a.signal );
				await promise;
				if( a.signal.aborted ) return;

				if( mScrollAnchor.image ){
					const rect = mScrollAnchor.image.getBoundingClientRect();
					window.scrollBy( 0, rect.top + rect.height * mScrollAnchor.ratioTop );

					mScrollAnchor.sampleX          = rect.left + rect.width / 2;
					mScrollAnchor.restore.image    = mScrollAnchor.image;
					mScrollAnchor.restore.ratioTop = mScrollAnchor.ratioTop;
				}

				prev_width = width;
				mScrollAnchor.avail = true;
			} )();
		}
	}
 }

async function open_workspace( ws_id )
{
	if( ! getLocalStorage( "policy-ok" ) ){
		document.getElementById( "policy-modal" ).showModal();
	}

	// 開くワークスペースを決定
	let ws = ws_id ?? getLocalStorage( "last-workspace" );
	if( ! ws ){
		ws = create_workspace( "Workspace", mAppName );
	}
	const sort_order = getLocalStorage( "workspace-sort", ws );

	const document_main = document.querySelector( "main" );
	if( mWorkspace ){
		document_main.removeChild( mWorkspace.getGallery() );
		document_main.removeChild( mWorkspace.getSidePins() );
	}

	mWorkspace = new Workspace( ws, mWorkspaceStore[ws].name );
	if( mWorkspaceStore[ws].pending ){
		mWorkspaceStore[ws] = mWorkspace.exportConfig();
		setLocalStorage( "workspaces", mWorkspaceStore );
	}
	document_main.appendChild( mWorkspace.getGallery() );
	document_main.appendChild( mWorkspace.getSidePins() );

	mWorkspace.user.progressTotal  = 0;
	mWorkspace.user.progressLoaded = 0;

	// ワークスペースを開く
	try{
		await mWorkspace.openAsync( sort_order );
	} catch( e ){
		lock_workspace_ui( true );
		console.error( e );

		mDialog.messageAsync( [
			"ワークスペースを開けませんでした。",
			"",
			e.stack || `${e.name}: ${e.message}`
		].join( "\n" ), "alert" );

		return;
	}

	lock_workspace_ui( false );
	setLocalStorage( "last-workspace", ws );

	// イベントハンドラ
	mWorkspace.addEventListener( "ws_update_config", ( e ) => {
		mWorkspaceStore[e.detail.id] = e.detail;
		setLocalStorage( "workspaces", mWorkspaceStore );
	} );

	mWorkspace.addEventListener( "ws_update_order", ( e ) => {
		setLocalStorage( "workspace-sort", [ e.detail.order, e.detail.id ] );
	} );

	mWorkspace.addEventListener( "it_knowndir", async ( e ) => {
		mWorkspace.user.progressLoaded++;
		mNotif.show( `フォルダ "${e.detail.dir.name}" は既にワークスペースに追加されています。` );
	} );

	mWorkspace.addEventListener( "it_add", ( e ) => {
		mWorkspace.user.progressTotal += e.detail.dirs.length;
	} );

	mWorkspace.addEventListener( "it_findimages", ( e ) => {
		mNotif.showProgress(
			`フォルダ "${e.detail.dir.name}" を読み込み中...`,
			mWorkspace.user.progressLoaded,
			mWorkspace.user.progressTotal
		 );
	} );

	mWorkspace.addEventListener( "it_foundimages", ( e ) => {
		update_status();
		mWorkspace.user.progressLoaded++;
		mWorkspace.user.progressTotal += e.detail.imageCount;
	} );

	mWorkspace.addEventListener( "it_preloadimage", ( e ) => {
		e.detail.image.element.imageTileObj = e.detail.image;
	} );

	mWorkspace.addEventListener( "it_loadimage", ( e ) => {
		mWorkspace.user.progressLoaded++;
		
		mNotif.showProgress(
			`${e.detail.dir.name} (${e.detail.count}/${e.detail.groupInfo.entries}) ${e.detail.image.fileHandle.name.slice( -32 )}`,
			mWorkspace.user.progressLoaded,
			mWorkspace.user.progressTotal
		 );
	} );

	mWorkspace.addEventListener( "it_sort_complete", () => {
		document.getElementById( "sort-modal" ).close();
		mNotif.show( "フォルダの表示順を更新しました。" );
	} );

	mWorkspace.addEventListener( "click", async ( e ) => {
		const img = e.target.closest( "img" );
		if( ! img || ! mWorkspace.getRootElement().contains( img ) ) return;
		
		await prepare_picview_async( img );

		mPicView.setUrl( mPicViewCache.get( img ) );
		mPicView.show();
	} );

	// リサイズ監視
	mScrollAnchor.initX   = mWorkspace.getRootElement().getBoundingClientRect().left + 5;
	mScrollAnchor.sampleX = mScrollAnchor.initX;
		
	const observer = new ResizeObserver( resize_observer() );
	observer.observe( mWorkspace.getRootElement() );

	// 登録ディレクトリのアクセス許可をチェック
	const denied_dirs = await mWorkspace.prepareToLoadAsync();
	if( ! await request_permission( "画像を再表示するにはアクセス許可が必要です。", denied_dirs ) ){
		await close_workspace();
		return;
	}

	// 画像をロード
	if( ! await mWorkspace.loadAsync( mWorkspaceStore[mWorkspace.id].scrollPos ) ) update_status();

	await mWorkspace.isBusyAsync();
	await mWorkspace.cleanupThumbsAsync().catch( ( e ) => {
		mDialog.messageAsync( [
			"未使用サムネイルのクリーンアップに失敗しました。",
			"",
			e.stack || `${e.name}: ${e.message}`
		].join( "\n" ), "alert" );
	} );
}

async function close_workspace( clear_cache )
{
	await mWorkspace.closeAsync( clear_cache );

	mPicView.hide();

	for ( const url_obj of mPicViewCache.values() ) {
		URL.revokeObjectURL( url_obj );
	}
	mPicViewCache.clear();
}

document.addEventListener( "DOMContentLoaded", async () => {
	apply_theme( getLocalStorage( "theme" ) );

	cleanupLocalStorage();

	mNotif = document.getElementById( "toastnotif" );

	// ワークスペースメニュー生成用フック
	const ws_button = document.getElementById( "switch" );
	mHook.set( ws_button, ( is_open ) => {
		if( ! is_open ) return;

		const fragment = document.createDocumentFragment();
		for( const ws of Object.keys( mWorkspaceStore ) ){
			const li     = document.createElement( "li" );
			const button = document.createElement( "button" );
			button.type = "button";
			button.textContent = mWorkspaceStore[ws].name;
			button.addEventListener( "click", async () => {
				await close_workspace();
				await open_workspace( ws )
			} );

			if( mWorkspace.isOpened() && ws === mWorkspace.id ) button.disabled = true;

			li.appendChild( button );
			fragment.appendChild( li );
		}

		const list = document.getElementById( "menu-workspaces-items" );
		if( list ) list.replaceChildren( fragment );
	} );

	// ポップアップメニュー開閉
	const popup_close = ( button ) => {
		const popup_buttons = document.querySelectorAll( ".popup-menu-button" );

		popup_buttons.forEach( ( p ) => {
			if( p === button ) return;

			const popup_menu = document.getElementById( p.dataset.popupFor );
			if( ! popup_menu.hidden ) p.focus();
			p.ariaExpanded = false;
			popup_menu.hidden = true;
		} );

		if( button?.dataset.popupFor ){
			const menu   = document.getElementById( button.dataset.popupFor );
			const hook   = mHook.get( button );
			const hidden = menu.hidden;
			if( hook ) hook( hidden );
			button.ariaExpanded = hidden;
			menu.hidden = ! hidden;
		}
	};
	document.addEventListener( "click", ( e ) => popup_close( e.target.closest( ".popup-menu-button" ) ) );

	// ポップアップメニューキー操作
	const popup_focus_move = ( direction ) => {
		const menu = document.querySelector( '.popup-menu-content:not([hidden]), dialog:open' );
		if( ! menu ) return false;

		const nodes = menu.querySelectorAll( "button:not([disabled]), input:not([disabled])" );
		const items = [ ...nodes ];
		const index = items.indexOf( document.activeElement );

		if( index === -1 ){
			items.at( direction > 0 ? 0 : direction ).focus();
		} else{
			items.at( ( index + direction ) % items.length ).focus();
		}
		return true;
	};
	const popup_move_menu = ( direction ) => {
		

	};
	document.addEventListener( "keydown", ( e ) => {
		switch( e.key ){
			case "Escape": 
				popup_close();
				break;
			case "ArrowUp":
				popup_focus_move( -1 ) && e.preventDefault();
				break;
			case "ArrowDown":
				popup_focus_move( 1 ) && e.preventDefault();
				break;
			case "ArrowLeft":
				break;
			case "ArrowRight":
				break;
		}
	} );




	
	mPicView.addEventListener( "pv_querymovable", () => {
		mPicView.movablePrevNext( mPicView.user.prevImage, mPicView.user.nextImage );
	} );
	
	mPicView.addEventListener( "pv_move", async ( e ) => {
		const img = e.detail.action === "previous" ? mPicView.user.prevImage : mPicView.user.nextImage;
	
		await prepare_picview_async( img );
		mPicView.setUrl( mPicViewCache.get( img ) );
	} );

	window.addEventListener( "scrollend", () => update_scroll_anchor() );

	document.body.appendChild( mDialog.getRootElement() );
	document.querySelector( "main" ).appendChild( mPicView.getRootElement() );

	lock_workspace_ui( true );

	// ワークスペースリスト読み込み
	mWorkspaceStore = getLocalStorage( "workspaces" );

	await open_workspace();
} );
