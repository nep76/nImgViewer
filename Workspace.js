/** @import * as ImageTileTypes from "./ImageTile.js" */

/** @typedef {ImageTileTypes.Image} ITImage */

import IndexedDbHash from "./IndexedDbHash.js";
import ImageTile from "./ImageTile.js";
import SidePins from "./SidePins.js";

export default class Workspace
{
	/** @type {Object} */
	user = {};

	/** @type {string} */
	id;

	/** @type {string} */
	name;

	#indexedDbHash;
	#imageTile;
	#sidePins;

	#scrollPos    = 0;
	#rebuildCache = false;

	#dirs     = {};
	#dirOrder = [];

	#handler = {
		scrollend: () => {
			if( ! this.#state.isOpened || document.querySelector( "dialog:modal" ) ) return;
			this.#state.restoreScroll = false;

			this.#scrollPos = window.scrollY;			
			this.#handler.ws_update_config();
		},

		ws_update_config: () => {
			this.#imageTile.getRootElement().dispatchEvent( new CustomEvent( "ws_update_config", {
				detail: this.exportConfig()
			} ) );
		},
		ws_update_order: () => {
			this.#imageTile.getRootElement().dispatchEvent( new CustomEvent( "ws_update_order", {
				detail: this.exportOrder()
			} ) );
		}
	}
	
	#state = {
		isOpened     : null,
		restoreDirs  : {},
		restoreOrder : [],
		restoreScroll: true,

		abort  : null,
		queue  : [],

		addAbort  : null,
		thumbAbort: null
	}

	constructor( id, name )
	{
		this.id   = id ?? crypto.randomUUID();
		this.name = name ?? "Workspace";
		
		this.#indexedDbHash = new IndexedDbHash( 3, [ "dirs", "thumbCache" ] );
		this.#imageTile     = new ImageTile( this.#indexedDbHash, "gallery" );
		this.#sidePins      = new SidePins( "sidepins" );

		this.#imageTile.addEventListener( "it_knowndir", async ( e ) => {
			const i = this.#dirOrder.indexOf( e.detail.id );
			if( i !== -1 ) this.#dirOrder.splice( i, 1 );

			await this.#indexedDbHash.removeDataImmediateAsync( "dirs", [ e.detail.id ] ).catch( ( err ) => {
				console.error( err );
			} );
		}) ;
	}

	exportConfig()
	{
		return {
			id          : this.id,
			name        : this.name,
			scrollPos   : this.#scrollPos,
			rebuildCache: this.#rebuildCache,
		};
	}

	exportOrder()
	{
		return {
			id   : this.id,
			order: [ ...this.#dirOrder ]
		};
	}

	async openAsync( dir_order )
	{
		if( this.#state.isOpened ){
			throw new Error ( "This workspace has been opened." );
		}

		this.#state.isOpened = new AbortController();

		let load_thumbs;
		try{			
			this.#indexedDbHash.switchDb( this.id );

			if( this.#rebuildCache ){
				this.#rebuildCache = false;
				await this.#imageTile.clearThumbnailsAsync();
			}

			load_thumbs = this.#imageTile.loadThumbsFromDbAsync();

			this.#state.restoreDirs  = await this.#indexedDbHash.loadDataImmediateAsync( "dirs" );

			const order_keys = [];
			for( const key of dir_order ){
				if( this.#state.restoreDirs[key] && ! order_keys.includes( key ) ) order_keys.push( key );
			}
			for( const key of Object.keys( this.#state.restoreDirs ) ){
				if( ! order_keys.includes( key ) ) order_keys.push( key );
			}

			this.#state.restoreOrder = order_keys;

			window.addEventListener( "scrollend", () => this.#handler.scrollend(), { signal: this.#state.isOpened.signal } );

			await load_thumbs;
		} catch( e ){
			this.#state.isOpened.abort();

			await load_thumbs?.catch( () => {} );
			
			this.#imageTile      = null;
			this.#indexedDbHash  = null;
			this.#state.isOpened = null;

			throw e;
		}
	}

	async closeAsync( clear_cache = false )
	{
		if( ! this.#state.isOpened ) return;

		await this.abortAsync();

		let clear;
		if( clear_cache ) clear = this.#imageTile.clearThumbnailsAsync();
		
		this.#state.isOpened.abort();
		this.#imageTile.clear();

		await clear;
		this.#state.isOpened = null;
	}

	async abortAsync()
	{
		this.#state.thumbAbort?.abort()
		this.#state.addAbort?.abort();

		await this.isBusyAsync();

		this.#state.thumbAbort = null;
		this.#state.addAbort   = null;
	}

	isOpened()
	{
		return this.#state.isOpened;
	}

	isBusyAsync()
	{
		if( this.#imageTile.waitForCreateThumbnailsAsync() || this.#imageTile.waitForParseImagesAsync() ){
			return Promise.all( [
				this.#imageTile.waitForCreateThumbnailsAsync(),
				this.#imageTile.waitForParseImagesAsync()
			] );
		}
		return null;
	}

	isTilingAsync()
	{
		return this.#imageTile.waitForParseImagesAsync();
	}

	async prepareToLoadAsync()
	{
		const dirs = [];

		for( const key of this.#state.restoreOrder ){
			dirs.push( { dirHandle: this.#state.restoreDirs[key].dirHandle } );
		}

		return dirs;
	}

	// { dirHandle: DIR_HANDLE, ... }
	async checkPermissionAsync( dirs )
	{
		const denied_dirs = [];
		
		for( const d of dirs ){
			const perm = await d.dirHandle.queryPermission( { mode: "read" } );
			if( perm !== "granted" ) denied_dirs.push( d );
		}
		return denied_dirs;
	}

	async requestPermissionAsync( dirs )
	{
		const denied_dirs = [];
		
		for( const d of dirs ){
			const perm = await d.dirHandle.requestPermission( { mode: "read" } );
			if( perm !== "granted" ) denied_dirs.push( d );
		}
		return denied_dirs;
	}

	async loadAsync( pos )
	{
		const dirs = [];

		for( const gid of this.#state.restoreOrder ){
			dirs.push( { dirHandle: this.#state.restoreDirs[gid].dirHandle, gid: gid } );
			delete this.#state.restoreDirs[gid];
		}

		const rs = setInterval( () => {
			if( ! this.#state.restoreScroll || ! this.isBusyAsync() || document.documentElement.scrollHeight >= pos + document.documentElement.clientHeight ){
				if( this.#state.restoreScroll ) window.scrollTo( window.scrollX, pos );
				this.#state.restoreScroll = false;
				clearInterval( rs );
			}
		}, 300 );

		return await this.#addImagesAsync( dirs );
	}

	async getDirByFilePickerAsync( id, startin )
	{
		let dir;
		try{
			dir = await window.showDirectoryPicker( { id: id, startIn: startin } );
		} catch( e ){
			if( e.name !== "AbortError" ){
				throw e;
			}
			return;
		}
		return dir;
	}

	// { dirHandle: DIR_HANDLE, gid: GID, ... }
	async #addImagesAsync( dirs )
	{
		if( ! dirs.length ) return 0;

		if( this.#state.thumbAbort ){
			this.#state.thumbAbort.abort();
			await this.#imageTile.waitForCreateThumbnailsAsync();
		}
		if( ! this.#state.addAbort ) this.#state.addAbort = new AbortController();
		this.#state.thumbAbort = new AbortController();

		this.#imageTile.addImagesByDirHandles( dirs, this.#state.addAbort.signal );
		this.#imageTile.createThumbnails( this.#state.thumbAbort.signal )

		let dir, cnt = dirs.length;
		const db_entry = {};

		// biome-ignore lint/suspicious/noAssignInExpressions: データ移動
		while( ( dir = dirs.shift() ) ){
			db_entry[dir.gid] = { dirHandle: dir.dirHandle };
			this.#dirOrder.push( dir.gid );
		}

		try{
			Object.assign( this.#dirs, await this.#indexedDbHash.saveDataImmediateAsync( "dirs", db_entry ) );
		} catch( e ){
			throw new Error( "Failed to store IndexedDB", { cause: e } );
		}

		return cnt;
	}

	async addAsync( dir_handle, gid = crypto.randomUUID() )
	{
		if( ! dir_handle ) return;
		
		await this.#addImagesAsync( [ { dirHandle: dir_handle, gid: gid } ] );
		this.#handler.ws_update_order();
	}

	async addsAsync( handle_and_gid_array )
	{
		await this.#addImagesAsync( handle_and_gid_array );
		this.#handler.ws_update_order();
	}

	async orderAsync( order )
	{
		this.#dirOrder = order;
		await this.#imageTile.reorderGroupsAsync( order );
	
		this.#handler.ws_update_order();
	}

	getOrder()
	{
		return [ ...this.#dirOrder ];
	}

	getRootElement()
	{
		return this.#imageTile.getRootElement();
	}

	getGallery()
	{
		return this.#imageTile.getRootElement();
	}

	getSidePins()
	{
		return this.#sidePins.getRootElement();
	}

	#getEventProvider( event )
	{
		let pv

		if( event.startsWith( "idh_" ) ){
			pv = this.#indexedDbHash;
		} else{
			pv = this.#imageTile;
		}

		return pv;
	}

	addEventListener( event, cb, flags = {} )
	{
		const provider = this.#getEventProvider( event );
		provider.addEventListener( event, cb, flags );
	}

	removeEventListener( event, cb, flags = {} )
	{
		const provider = this.#getEventProvider( event );
		provider.removeEventListener( event, cb, flags );
	}

	dispatchEvent( event ){
		this.#imageTile.getRootElement().dispatchEvent( event );
	}

	setName( name ){
		this.name = name;
		this.#handler.ws_update_config();
	}

	getDirs()
	{
		return Object.freeze( { ...this.#dirs } );
	}

	getImagesCount()
	{
		return this.#imageTile.getImagesCount();
	}

	getGroupInfo( gid )
	{
		return this.#imageTile.getGroupInfo( gid );
	}

	reorderGroupsAsync( gid_order )
	{
		return this.#imageTile.reorderGroupsAsync( gid_order );
	}

	reCalcTilingAsync( width, signal )
	{
		return this.#imageTile.reCalcTilingAsync( width, signal );
	
	}

	cleanupThumbsAsync()
	{
		return this.#imageTile.cleanupThumbnailsAsync();
	}

	clearDatabaseAsync()
	{
		return this.#indexedDbHash.clearDbAsync();
	}
}