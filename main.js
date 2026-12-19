import IndexedDbHash from "./IndexedDbHash.js";
import ImageTile from "./ImageTile.js";
import PicView from "./PicView.js";
import ToastNotification from "./ToastNotification.js";
import ConfirmDialog from "./MessageDialog.js";

const mAppName = "nImgViewer";

const mIndexedDbHash = new IndexedDbHash( 3, [ "dirs", ...ImageTile.requiredDbKeys ] );
const mImageTile     = new ImageTile( mIndexedDbHash, "gallery" );
const mPicView       = new PicView();
const mNotification  = new ToastNotification();
const mDialog        = new ConfirmDialog();

const mAddImageState = {
	abortCtrl    : null,
	queue        : [],
	runHandlers  : 0
};

const mThumbState = {
	abortCtrl: null
};

const mReCalcState = {
	abortCtrl  : null,
	lastPromise: null,
	pending    : false
};

const mHook = new WeakMap();

let mCurrentWorkspace;
let mWorkspaces;

let mDirs = {};
let mDirOrder = [];
let mDeniedDirHandle = {};

let mDraftOrder = [];
let mDragSrcGid = null;

let mRestoreScroll = true;

function cleanupLocalStorage()
{
	localStorage.removeItem( "clear-db" );
	localStorage.removeItem( "dir-order" );
}

function setLocalStorage( id, data )
{
	try{
		switch( id ){
			case "theme":
				localStorage.setItem( id, ( parseInt( data, 10 ) || 0 ) % 3 );
				break;
			case "policy-ok":
			case "clear-db":
				localStorage.setItem( id, data ? 1 : 0 );
				break;
			case "scroll-pos":
				if( document.querySelector( "dialog:modal" ) ) break;
				localStorage.setItem( id, parseInt( data, 10 ) || 0 );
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
			case "dir-order":
				if( Array.isArray( data ) ){
					localStorage.setItem( id, JSON.stringify( data ) );
				} else{
					throw new Error( "Invalid argument" );
				}
				break;
			default:
				throw new Error( "Invalid ID" );
		}
	} catch( e ){
		console.error( e );
		return false;
	}
	return true;
}

function getLocalStorage( id, params )
{
	let v;
	
	if( ! params ) v = localStorage.getItem( id );

	switch( id ){
		case "theme":
		case "scroll-pos":
			return parseInt( v, 10 ) || 0;
		case "policy-ok":
		case "clear-db":
			return v === "1";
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
		case "dir-order":
			if( v ){
				const order = JSON.parse( v );
				if( Array.isArray( order ) ){
					return order;
				} else{
					console.error( "dir-order is not array." );
				}
			}
			return [];
	}
	
	return null;
}

async function init()
{
	if( ! getLocalStorage( "policy-ok" ) && ! Object.keys( mDirs ).length ){
		document.getElementById( "policy-modal" ).showModal();
	}

	mWorkspaces = getLocalStorage( "workspaces" );
	let ws = getLocalStorage( "last-workspace" );

	if( ! ws ) ws = create_workspace( "Workspace", "nImgViewer" );

	await open_workspace_with_fallback_async( ws );
}

function compare_dir_name( a, b, asc = true )
{
	const name_a = mDirs[a]?.dirHandle.name ?? "";
	const name_b = mDirs[b]?.dirHandle.name ?? "";
	return asc
		? name_a.localeCompare( name_b, undefined, { numeric: true } )
		: name_b.localeCompare( name_a, undefined, { numeric: true } );
}

async function resize_tiling()
{
	if( ! mReCalcState.lastPromise ){
		mReCalcState.abortCtrl   = new AbortController();
		mReCalcState.lastPromise = mImageTile.reCalcTilingAsync( mReCalcState.abortCtrl.signal );
	} else if( ! mReCalcState.pending ){
		mReCalcState.pending = true;
		mReCalcState.abortCtrl.abort();

		await mReCalcState.lastPromise.catch( ( e ) => {
			console.error( e );
		} );

		mReCalcState.abortCtrl   = new AbortController();
		mReCalcState.lastPromise = mImageTile.reCalcTilingAsync( mReCalcState.abortCtrl.signal );
		mReCalcState.pending     = false;
	}

	const current_promise = mReCalcState.lastPromise;

	mReCalcState.lastPromise.finally( () => {
		if( mReCalcState.lastPromise !== current_promise ) return;

		mReCalcState.abortCtrl   = null;
		mReCalcState.lastPromise = null;
		mReCalcState.pending     = false;
	} );
}

function render_sort_list( focus_gid = null, focus_direction = null )
{
	const sort_list = document.getElementById( "sort-list" );
	const empty     = document.getElementById( "sort-empty" );
	const has_dirs  = mDraftOrder.length > 0;
	const can_sort  = mDraftOrder.length > 1;

	sort_list.hidden = ! has_dirs;
	empty.hidden     = has_dirs;

	document.getElementById( "sort-name-asc" ).disabled  = ! can_sort;
	document.getElementById( "sort-name-desc" ).disabled = ! can_sort;
	document.getElementById( "sort-reverse" ).disabled   = ! can_sort;
	document.getElementById( "sort-ok" ).disabled        = ! has_dirs;

	const fragment = document.createDocumentFragment();
	let focus_target = null;

	mDraftOrder.forEach( ( gid, index ) => {
		const dir = mDirs[gid];
		if( ! dir ) return;

		const g_info = mImageTile.getGroupInfo( gid );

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

function init_workspace_entry( ws, name )
{
	return {
		id  :ws,
		name: name,

		rebuildCache: false,
	}
}

function create_workspace( name, id = null )
{
	const ws = id ?? `${mAppName}-${crypto.randomUUID()}`;

	if( typeof name !== "string" || name === "" ){
		return null;
	}

	mWorkspaces[ws] = init_workspace_entry( ws, name );
	setLocalStorage( "workspaces", mWorkspaces );

	return ws;
}

async function open_workspace_async( id )
{
	if( ! id ) return false;

	console.log( "open_ws");
	// dエントリがない場合
	if( ! Object.hasOwn( mWorkspaces, id ) ){
		return false;
	} else{
		mDirOrder = getLocalStorage( "workspace-sort", id );
	}

	mIndexedDbHash.switch( id );

	if( mWorkspaces[id].rebuildCache ){
		mWorkspaces[id].rebuildCache = false;
		setLocalStorage( "workspaces", mWorkspaces );
		await mImageTile.clearThumbnailsAsync();
	}

	try{
		mDirs = await mIndexedDbHash.loadDataAsync( "dirs" );

		const keys = Object.keys( mDirs );
		if( keys.length !== mDirOrder.length ){
			for( const key of keys ){
				if( ! mDirOrder.includes( key ) ) mDirOrder.push( key )
			}
			setLocalStorage( "workspace-sort", [ mDirOrder, id ] );
		}

		await mImageTile.loadThumbsFromDbAsync();
		
		mCurrentWorkspace = id;
		setLocalStorage( "last-workspace", mCurrentWorkspace );
	} catch( e ){
		console.error( e );
		mNotification.show( "ワークスペースの読み込みに失敗しました。", true );
		return;
	}

	for( const key of mDirOrder ){
		const perm = await mDirs[key].dirHandle.queryPermission( { mode: "read" } );
		if( perm === "granted" ){
			add_image_wrapper( mDirs[key].dirHandle, key );
		} else{
			mDeniedDirHandle[key] = mDirs[key];
		}
	}

	if( Object.keys( mDeniedDirHandle ).length ){
		document.getElementById( "rebuild-modal" ).showModal();
	} else{
		update_status();
		await mAddImageState.lastPromise;
		await mImageTile.waitForParseImages();
		await mImageTile.waitForCreateThumbnails();
		console.log( "cleanup");
		await mImageTile.cleanupThumbnailsAsync();
	}
	
	if( ! mReCalcState.pending ){
		resize_tiling();
	}	

	return true;
}

async function open_workspace_with_fallback_async( ws )
{
	if( ! await open_workspace_async( ws ) ){
		ws = null;
		const ws_list = await mIndexedDbHash.getDbListAsync();
		for( const fb_ws of ws_list ){
			if( fb_ws.startsWith( mAppName ) ){
				ws = fb_ws;
			}
		}
		if( ws === null ) ws = create_workspace( "Workspace" );
		if( ! await open_workspace_async( ws ) ){
			throw new Error( `Failed to init db: ${ws}` );
		}
	}
}

async function close_workspace_async()
{
	mAddImageState.abortCtrl?.abort();
	mThumbState.abortCtrl?.abort();

	const results = await Promise.allSettled( [
		mImageTile.waitForParseImages(),
		mImageTile.waitForCreateThumbnails()
	] );

	results.forEach( ( e ) => {
		if( e.status === "rejected" && e.reason.name !== "AbortError" ){
			console.error( e.reason );
		}
	} );

	mAddImageState.queue.length = 0;

	mImageTile.clear();
	update_status();
}

async function switch_workspace_async( ws )
{
	await close_workspace_async();
	await open_workspace_async( ws );
}

function update_status()
{
	const cnt = mImageTile.getImagesCount();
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

function add_image_wrapper( dir_handle, id )
{
	if( dir_handle ){
		mAddImageState.queue.push( [ dir_handle, id ] );
	}
	
	if( mAddImageState.lastPromise ) return mAddImageState.lastPromise;

	mAddImageState.abortCtrl   = new AbortController();
	mAddImageState.lastPromise = ( async () => {
		try{
			mThumbState.abortCtrl?.abort();
			try{
				await mImageTile.waitForCreateThumbnails();
			} catch( e ){
				console.error( e );
			} finally{
				mThumbState.abortCtrl = new AbortController();
			};

			while( ! mAddImageState.abortCtrl.signal.aborted ){
				if( ! mAddImageState.queue.length ) break;

				let dirs = [], dir;
				while( ( dir = mAddImageState.queue.shift() ) ){
					dirs.push( dir );
				}

				mImageTile.addImagesByDirHandles( dirs, mAddImageState.abortCtrl.signal );
				mImageTile.createThumbnails( mThumbState.abortCtrl.signal );
			}
		} catch( e ){
			console.error( e );
		} finally{
			mAddImageState.queue.length = 0;
			mAddImageState.lastPromise = null;
		}
	} )();

	return mAddImageState.lastPromise;
}

async function prepare_picview_async( cur )
{
	if( ! cur ) throw new Error( `prepare_picview_async failed: ${cur}` );

	const [ prev, next ] = [ cur.element.previousElementSibling, cur.element.nextElementSibling ];

	if( ! cur.user.origUrl ){
		await cur.getFileObjAsync();
		cur.user.origUrl = URL.createObjectURL( cur.fileObj );
	}

	mPicView.user.curImage  = cur;
	mPicView.user.prevImage = prev ? prev.imageTileObj : null;
	mPicView.user.nextImage = next ? next.imageTileObj : null;
}

async function confirm_workspace_name( expl )
{
	const p = document.createElement( "p" );
	const input_name = document.createElement( "input" );
	input_name.type ="text";
	input_name.autofocus = true;

	p.appendChild( input_name );

	let name;
	const r = await mDialog.confirm( [ expl, "ワークスペース名", p ], "", {
			handler: () => {
				name = input_name.value.trim();
				return name.length;
			},
			focus: "none",
			enterToConfirm: true
		}
	);

	if( r ){
	    if( name.length > 32 ){
			console.log( "OV");
			await mDialog.message( `ワークスペース名が長すぎます: ${name.length} / 32` );
			return null;
   		}

		// biome-ignore lint/suspicious/noControlCharactersInRegex: 入力のチェック
		if( /[\u0000-\u001F\u007F]/.test( name ) ){
			await mDialog.message( `ワークスペース名に使用できない文字が含まれてます。`)
			return null;
		}

		return name;
	} else{
		return undefined;
	}
}

window.addEventListener( "scrollend", () => {
	mRestoreScroll = false;
	setLocalStorage( "scroll-pos", window.scrollY );
} );

document.getElementById( "app-name" ).addEventListener( "click", () => {
	document.getElementById( "policy-modal" ).showModal();
} );

document.getElementById( "policy-ok" ).addEventListener( "click", () => {
	document.getElementById( "policy-modal" ).close();
	setLocalStorage( "policy-ok", true );
} );

document.getElementById( "add" ).addEventListener( "click", async ( e ) =>
{
	const add_button   = e.currentTarget;

	if( ! mAddImageState.runHandlers ){
		add_button.disabled = true;
	}

	mAddImageState.runHandlers++;

	let dir;
	const id  = crypto.randomUUID();

	try{
		dir = await window.showDirectoryPicker();
		
		if( ! dir ) return;

		try{
			Object.assign( mDirs,
				await mIndexedDbHash.storeDataAsync( "dirs", { [id]: { dirHandle: dir } } )
			);
			if( ! mDirOrder.includes( id ) ){
				mDirOrder.push( id );
				setLocalStorage( "workspace-sort", [ mDirOrder, mCurrentWorkspace ] );
			}
		} catch( e ){
			console.error( e );
			mNotification.show( `フォルダ "${dir.name}" はワークスペースに追加されましたがフォルダ自体の登録には失敗しました。このフォルダの画像は次回読み込まれません。` );
		}
	} catch( e ){
		if( e.name !== "AbortError" ){
			console.error( e );
		}
		return;
	} finally{
		if( ! --mAddImageState.runHandlers ){
			add_button.disabled   = false;
		}
	}

	add_image_wrapper( dir, id );

	update_status();
} );

/*document.getElementById( "delete-ok" ).addEventListener( "click", async ( e ) => {
	const clear_button = e.currentTarget;
	const add_button   = document.getElementById( "add" );

	clear_button.disabled = true;
	add_button.disabled   = true;

	try {
		await close_workspace();
		
		localStorage.clear();
		await mIndexedDbHash.clearDbAsync();

		mDirs = {};
		mDirOrder = [];
	} catch( e ){
		console.error( e );
	} finally{
		clear_button.disabled = false;
		add_button.disabled   = false;

		mNotification.show( "すべての設定が削除されました。" );
	}

	document.getElementById( "delete-modal" ).close();
} );*/

document.getElementById( "reset" ).addEventListener( "click", async () => {
	await mDialog.confirm(
		document.createRange().createContextualFragment( `
			<p>すべての設定とワークスペースを初期化します。<br>この操作は取り消せません。</p>
			<p>表示がおかしい場合は再構築を選択してください。</p>
		`), "alert", {
			handler: async () => {
				try {
					const db_list = await mIndexedDbHash.getDbListAsync();

					await close_workspace_async();
					
					for( const db of db_list ){
						mIndexedDbHash.switch( db );
						await mIndexedDbHash.clearDbAsync();
					}
					mIndexedDbHash.switch( "nImgViewer" );

					localStorage.clear();

					mDirs = {};
					mDirOrder = [];
					mCurrentWorkspace = "";
					mWorkspaces = {};
				} catch( e ){
					console.error( e );
				} finally{
					mNotification.show( "すべての設定が削除されました。" );
				}
				return true;
			}
		}
	);

	await mDialog.message(
		document.createRange().createContextualFragment( `
			<p>すべての設定が削除されました。<br>アプリケーションを今後使用しない場合は、このままタブまたはウィンドウを閉じてください。</p>
			<p>OKボタンを押すか、ページを再読み込み、または再アクセスすると、初期データが作成されます。</p>
		`), "alert" );

	await init();
} );

document.getElementById( "workspace-rebuild" ).addEventListener( "click", async () => {
	mWorkspaces[mCurrentWorkspace].rebuildCache = true;
	setLocalStorage( "workspaces", mWorkspaces );
	mNotification.show( `${mWorkspaces[mCurrentWorkspace].name} のデータベースを再構築します。このままリロードしてください。`, true );
} );

document.getElementById( "rebuild-ok" ).addEventListener( "click", async () => {
	document.getElementById( "rebuild-modal" ).close();

	const desc = document.getElementById( "rebuild-desc" );
	try{
		const accpeted_dir_handle = {};
		for( const key of Object.keys( mDeniedDirHandle ) ){
			const perm = await mDeniedDirHandle[key].dirHandle.requestPermission( { mode: "read" } );
			if( perm !== "granted" ){
				console.log( `Permission denied to read the directory: ${mDeniedDirHandle[key].dirHandle.name }` );
			} else{
				accpeted_dir_handle[key] = mDeniedDirHandle[key];
			}
			delete mDeniedDirHandle[key];
		}

		let reorder = false;
		for( const key of mDirOrder ){
			if( ! ( key in accpeted_dir_handle ) ) continue;
			add_image_wrapper( accpeted_dir_handle[key].dirHandle, key );
			update_status();
			reorder = true;
		}

		if( reorder ){
			mImageTile.reorderGroups( mDirOrder );
			resize_tiling();
		}
	} finally{
		const cnt_denied = Object.keys( mDeniedDirHandle ).length;
		if( cnt_denied ){
			desc.textContent = `あと ${cnt_denied} フォルダに対して許可が必要です。`;
			document.getElementById( "rebuild-modal" ).showModal();
		} else{
			await mAddImageState.lastPromise;
			await mImageTile.waitForParseImages();
			await mImageTile.waitForCreateThumbnails();
			await mImageTile.cleanupThumbnailsAsync();
		}
	}

	mDeniedDirHandle = {};
} );

document.getElementById( "rebuild-abort" ).addEventListener( "click", async () => {
	document.getElementById( "rebuild-modal" ).close();
	mDeniedDirHandle = {};

	update_status();

	mNotification.show( "アクセスが拒否されたため処理を中断しました。再試行するにはページを再読み込みしてください。", true );
} );

document.getElementById( "sort" ).addEventListener( "click", () => {
	if(mDirOrder ) mDraftOrder = [ ...mDirOrder ];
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

document.getElementById( "sort-cancel" ).addEventListener( "click", () => {
	document.getElementById( "sort-modal" ).close();
} );

document.getElementById( "sort-ok" ).addEventListener( "click", async () => {
	const ok_button     = document.getElementById( "sort-ok" );
	const cancel_button = document.getElementById( "sort-cancel" );

	ok_button.disabled     = true;
	cancel_button.disabled = true;

	try{
		mDirOrder = mDraftOrder;
		setLocalStorage( "workspace-sort", [ mDirOrder, mCurrentWorkspace ] );
		mImageTile.reorderGroups( mDirOrder );
		resize_tiling();

		document.getElementById( "sort-modal" ).close();
		mNotification.show( "フォルダの表示順を更新しました。" );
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
		
	mWorkspaces[mCurrentWorkspace].name = name;
	setLocalStorage( "workspaces", mWorkspaces );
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
		await close_workspace_async();
		if( await open_workspace_async( ws ) ){
			setLocalStorage( "workspaces", mWorkspaces );
		} else{
			console.error( `Failed to open workspace: ${name} ${ws}` );
		}
	} else{
		console.error( `Failed to create workspace: ${name} ${ws}` );
	}
} );

document.getElementById( "workspace-remove").addEventListener( "click", async () => {
	const r = await mDialog.confirm( `${mWorkspaces[mCurrentWorkspace].name} ワークスペースを削除しますか？`, "alert" );

	if( r ){
		await close_workspace_async();
		await mIndexedDbHash.clearDbAsync();
		delete mWorkspaces[mCurrentWorkspace];
		setLocalStorage( "workspaces", mWorkspaces );
		setLocalStorage( "workspace-sort", [ null, mCurrentWorkspace ] );
		await open_workspace_with_fallback_async( mCurrentWorkspace );
	}
} );

document.addEventListener( "DOMContentLoaded", async () => {
	apply_theme( getLocalStorage( "theme" ) );

	mIndexedDbHash.addEventListener( "idh_upgrade", () => {
		mNotification.show( "ワークスペースが初期化されました。", true );
	} );

	cleanupLocalStorage();

	const scroll_y = getLocalStorage( "scroll-pos" );
	const restore_position = setInterval( () => {
		if( ! mRestoreScroll || document.documentElement.scrollHeight >= scroll_y + document.documentElement.clientHeight ){
			if( mRestoreScroll ) window.scrollTo( window.scrollX, scroll_y );
			mRestoreScroll = false;
			clearInterval( restore_position );
		}
	}, 100 );

	mPicView.addEventListener( "pv_querymovable", () => {
		mPicView.movablePrevNext( mPicView.user.prevImage, mPicView.user.nextImage );
	} );
	
	mPicView.addEventListener( "pv_move", async ( e ) => {
		const cur = e.detail.action === "previous" ? mPicView.user.prevImage : mPicView.user.nextImage;
	
		await prepare_picview_async( cur );
		mPicView.setUrl( cur.user.origUrl );
	} );

	mImageTile.addEventListener( "click", async ( e ) => {
		const img = e.target.closest( "img" );
		if( ! img || ! mImageTile.getRootElement().contains( img ) ) return;
		
		await prepare_picview_async( img.imageTileObj );

		mPicView.setUrl( img.imageTileObj.user.origUrl );
		mPicView.show();
	} );

	mImageTile.addEventListener( "it_knowndir", async ( e ) => {
		mNotification.show( `フォルダ "${e.detail.dir.name}" は既にワークスペースに追加されています。` );
		delete mDirs[e.detail.id];
		mDirOrder = mDirOrder.filter( ( id ) => id !== e.detail.id );
		setLocalStorage( "workspaces-sort", mCurrentWorkspace );
		await mIndexedDbHash.removeDataAsync( "dirs", [ e.detail.id ] ).catch( ( e ) => {
			console.error( e );
		} );
	} );
	
	mImageTile.addEventListener( "it_findimages", () => {
		update_status();
	} );

	mImageTile.addEventListener( "it_preloadimage", ( e ) => {
		mNotification.show( `${e.detail.dir.name} (${e.detail.count}/${e.detail.groupInfo.entries}) ${e.detail.image.fileHandle.name}` );
	} );

	const ws_button = document.getElementById( "switch" );
	mHook.set( ws_button, ( is_open ) => {
		if( ! is_open ) return;

		const fragment = document.createDocumentFragment();
		for( const ws of Object.keys( mWorkspaces ) ){
			const li     = document.createElement( "li" );
			const button = document.createElement( "button" );
			button.type = "button";
			button.textContent = mWorkspaces[ws].name;
			button.addEventListener( "click", async () => {
				await switch_workspace_async( ws )
			} );

			if( ws === mCurrentWorkspace ) button.disabled = true;

			li.appendChild( button );
			fragment.appendChild( li );
		}

		const list = document.getElementById( "menu-workspaces-items" );
		if( list ) list.replaceChildren( fragment );
	} );

	const popup_buttons = document.querySelectorAll( ".popup-menu-button" );
	document.addEventListener( "click", ( e ) => {
		const button = e.target.closest( ".popup-menu-button" );

		popup_buttons.forEach( ( p ) => {
			if( p === button ) return;

			const popup_menu = document.getElementById( p.dataset.popupFor );
			popup_menu.hidden = true;
		} );

		if( button?.dataset.popupFor ){
			const menu = document.getElementById( button.dataset.popupFor );
			const hook = mHook.get( button );
			if( hook ) hook( menu.hidden );
			menu.hidden = ! menu.hidden;
		}
	} );

	document.body.appendChild( mPicView.getRootElement() );
	document.body.appendChild( mNotification.getRootElement() );
	document.body.appendChild( mDialog.getRootElement() );
	document.querySelector( "main" ).appendChild( mImageTile.getRootElement() );

	const observer = new ResizeObserver( ( () => {
		let prev_width = null;

		return async ( entries ) => {
			for( const e of entries ){
				if(
					e.target !== mImageTile.getRootElement() ||
					e.contentRect.width === prev_width       ||
					mReCalcState.pending
				) break;

				setLocalStorage( "scroll-pos", window.scrollY );

				prev_width = e.contentRect.width;
				resize_tiling();
				
				break;
			}
		}
	} )() );

	observer.observe( mImageTile.getRootElement() );
	
	await init();
} );
