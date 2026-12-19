import IndexedDbHash from "./IndexedDbHash.js";
import ImageTile from "./ImageTile.js";
import PicView from "./PicView.js";
import ToastNotification from "./ToastNotification.js";

const mAppName = "nImgViewer";

const mIndexedDbHash = new IndexedDbHash( 3, [ "dirs", ...ImageTile.requiredDbKeys ] );
const mImageTile     = new ImageTile( mIndexedDbHash, "gallery" );
const mPicView       = new PicView();
const mNotification  = new ToastNotification();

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

let mCurrentWorkspace;
let mWorkspaces;

let mDirs = {};
let mDirOrder = [];
let mDeniedDirHandle = {};

let mDraftOrder = [];
let mDragSrcGid = null;

let mRestoreScroll = true;

function chkLocalStorage()
{
	const dir_order = localStorage.Item( "dir-order" );
	if( dir_order ){
		const order = JSON.parse( dir_order );
		if( Array.isArray( order ) ){
			// 移行
		}
		localStorage.removeItem( "dir-order" );
	}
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
					if( ws && Array.isArray( sort ) ){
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
			return v ?? "nImgViewer";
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

function create_workspace( name )
{
	const ws = `${mAppName}-${crypto.randomUUID()}`;

	if( typeof name !== "string" || name === "" ){
		return null;
	}

	mWorkspaces[ws] = {
		id  : ws,
		name: name,
		dirOrder: []
	};

	return ws;
}

async function open_workspace( id )
{
	if( ! await mIndexedDbHash.findDbAsync( id ) ){
		return false;
	}
	mIndexedDbHash.switch( id );

	// dbはあるがエントリがない場合
	if( ! Object.hasOwn( mWorkspaces, id ) ){
		mWorkspaces[id] = {
			id: id,
			name: "Untitled",
		};
		mDirOrder = [];
	} else{
		mDirOrder = getLocalStorage( "workspace-sort", id );
	}

	return true;
}

async function close_workspace()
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
	const clear_button = document.getElementById( "delete-ok" );

	if( ! mAddImageState.runHandlers ){
		add_button.disabled   = true;
		clear_button.disabled = true;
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
			mNotification.show( `フォルダ "${dir.name}" はギャラリーに追加されましたがフォルダ自体の登録には失敗しました。このフォルダの画像は次回読み込まれません。` );
		}
	} catch( e ){
		if( e.name !== "AbortError" ){
			console.error( e );
		}
		return;
	} finally{
		if( ! --mAddImageState.runHandlers ){
			add_button.disabled   = false;
			clear_button.disabled = false;
		}
	}

	add_image_wrapper( dir, id );

	update_status();
} );

document.getElementById( "delete-ok" ).addEventListener( "click", async ( e ) => {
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
} );

document.getElementById( "delete-reset" ).addEventListener( "click", async () => {
	setLocalStorage( "clear-db", true );
	document.getElementById( "delete-modal" ).close();
	mNotification.show( "データベースを再構築します。このままページをリロードしてください。", true );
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
			mImageTile.cleanupThumbnailsAsync();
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

document.addEventListener( "DOMContentLoaded", async () => {
	apply_theme( getLocalStorage( "theme" ) );

	mIndexedDbHash.addEventListener( "idh_upgrade", () => {
		mNotification.show( "ギャラリーが初期化されました。", true );
	} );

	//if( getLocalStorage( "clear-db" ) ){
	//	setLocalStorage( "clear-db", false );
	//	mImageTile.clearThumbnailsAsync();
	//}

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
		mNotification.show( `フォルダ "${e.detail.dir.name}" は既にギャラリーに追加されています。` );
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
			menu.hidden = ! menu.hidden;
		}
	} );
	

	document.body.appendChild( mPicView.getRootElement() );
	document.body.appendChild( mNotification.getRootElement() );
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
	
	
	mWorkspaces = getLocalStorage( "workspaces" );
	let ws = getLocalStorage( "last-workspace" );
	if( ! await open_workspace( ws ) ){
		ws = null;
		const ws_list = await mIndexedDbHash.getDbListAsync();
		for( const fb_ws of ws_list ){
			if( fb_ws.startsWith( mAppName ) ){
				ws = fb_ws;
			}
		}
		if( ws === null ) ws = create_workspace( "Workspace" );
		if( ! await open_workspace( ws ) ){
			throw new Error( "Failed to init db" );
		}
	}
	mCurrentWorkspace = ws;

	try{
		mDirs = await mIndexedDbHash.loadDataAsync( "dirs" );

		const keys = Object.keys( mDirs );
		if( keys.length !== mDirOrder.length ){
			for( const key of keys ){
				if( ! mDirOrder.includes( key ) ) mDirOrder.push( key )
			}
			setLocalStorage( "workspace-sort", [ mDirOrder, mCurrentWorkspace ] );
		}

		await mImageTile.loadThumbsFromDbAsync();
	} catch( e ){
		console.error( e );
		mNotification.show( "ギャラリーの読み込みに失敗しました。", true );
		return;
	}

	if( ! getLocalStorage( "policy-ok" ) && ! Object.keys( mDirs ).length ){
		document.getElementById( "policy-modal" ).showModal();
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
		mImageTile.cleanupThumbnailsAsync();
	}
	
	if( ! mReCalcState.pending ){
		resize_tiling();
	}	
} );
