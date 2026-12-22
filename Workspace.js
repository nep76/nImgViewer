import IndexedDbHash from "./IndexedDbHash.js";
import ImageTile from "./ImageTile.js";

export default class Workspace
{
	#indexedDbHash;
	#imageTile;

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

		this.#imageTile.addEventListener( "it_knowndir", async ( e ) => {
			const i = this.#dirOrder.indexOf( e.detail.id );
			if( i !== -1 ) this.#dirOrder.splice( i, 1 );

			await this.#indexedDbHash.removeDataAsync( "dirs", [ e.detail.id ] ).catch( ( err ) => {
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

	async open( dir_order )
	{
		if( this.#state.isOpened ){
			throw new Error ( "This workspace has been opened." );
		}

		this.#state.isOpened = new AbortController();

		let load_thumbs;
		try{
			this.#indexedDbHash.switch( this.id );

			if( this.#rebuildCache ){
				this.#rebuildCache = false;
				await this.#imageTile.clearThumbnailsAsync();
			}

			load_thumbs = this.#imageTile.loadThumbsFromDbAsync();

			this.#state.restoreDirs  = await this.#indexedDbHash.loadDataAsync( "dirs" );
			this.#state.restoreOrder = dir_order;

			const keys = Object.keys( this.#state.restoreDirs );
			if( keys.length !== this.#state.restoreOrder.length ){
				for( const key of keys ){
					if( ! this.#state.restoreOrder.includes( key ) ) this.#state.restoreOrder.push( key );
				}
			}

			window.addEventListener( "scrollend", () => this.#handler.scrollend(), { signal: this.#state.isOpened.signal } );

			await load_thumbs;
		} catch( e ){
			console.error( e );

			this.#state.isOpened.abort();

			await load_thumbs?.catch( () => {} );
			
			this.#imageTile      = null;
			this.#indexedDbHash  = null;
			this.#state.isOpened = null;

			return null;
		}
	}

	async close( clear_cache = false )
	{
		if( ! this.#state.isOpened ){
			throw new Error( "This workspace is not opened yet" );
		}
		await this.abort();

		let clear;
		if( clear_cache ) clear = this.#imageTile.clearThumbnailsAsync();
		
		this.#state.isOpened.abort();
		this.#imageTile.clear();

		await clear;
		this.#state.isOpened = null;
	}

	async abort()
	{
		this.#state.thumbAbort?.abort()
		this.#state.addAbort?.abort();

		await this.isBusy();

		this.#state.thumbAbort = null;
		this.#state.addAbort   = null;
	}

	isOpened()
	{
		return this.#state.isOpened;
	}

	isBusy()
	{
		if( this.#imageTile.waitForCreateThumbnails() || this.#imageTile.waitForParseImages() ){
			return Promise.all( [
				this.#imageTile.waitForCreateThumbnails(),
				this.#imageTile.waitForParseImages()
			] );
		}
		return null;
	}

	isTiling()
	{
		return this.#imageTile.waitForParseImages();
	}

	async prepareToLoad()
	{
		const dirs = [];

		for( const key of this.#state.restoreOrder ){
			dirs.push( { dirHandle: this.#state.restoreDirs[key].dirHandle } );
		}
		
		return dirs;
	}

	// { dirHandle: DIR_HANDLE, ... }
	async checkPermission( dirs )
	{
		const denied_dirs = [];
		
		for( const d of dirs ){
			const perm = await d.dirHandle.queryPermission( { mode: "read" } );
			if( perm !== "granted" ) denied_dirs.push( d );
		}
		return denied_dirs;
	}

	async requestPermission( dirs )
	{
		const denied_dirs = [];
		
		for( const d of dirs ){
			const perm = await d.dirHandle.requestPermission( { mode: "read" } );
			if( perm !== "granted" ) denied_dirs.push( d );
		}
		return denied_dirs;
	}

	async load( pos )
	{
		const dirs = [];

		for( const gid of this.#state.restoreOrder ){
			dirs.push( { dirHandle: this.#state.restoreDirs[gid].dirHandle, gid: gid } );
			delete this.#state.restoreDirs[gid];
		}

		const rs = setInterval( () => {
			if( ! this.#state.restoreScroll || document.documentElement.scrollHeight >= pos + document.documentElement.clientHeight ){
				if( this.#state.restoreScroll ) window.scrollTo( window.scrollX, pos );
				this.#state.restoreScroll = false;
				clearInterval( rs );
			}
		}, 300 );

		return await this.#addImages( dirs );
	}

	async getDirByFilePicker( id, startin )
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
	async #addImages( dirs )
	{
		if( ! dirs.length ) return 0;

		if( this.#state.thumbAbort ){
			this.#state.thumbAbort.abort();
			await this.#imageTile.waitForCreateThumbnails();
		}
		if( ! this.#state.addAbort ) this.#state.addAbort = new AbortController();
		this.#state.thumbAbort = new AbortController();

		this.#imageTile.addImagesByDirHandles( dirs, this.#state.addAbort.signal );
		this.#imageTile.createThumbnails( this.#state.thumbAbort.signal )

		let dir, cnt = dirs.length;
		const db_entry = {};
		while( ( dir = dirs.shift() ) ){
			db_entry[dir.gid] = { dirHandle: dir.dirHandle };
			this.#dirOrder.push( dir.gid );
		}

		try{
			Object.assign( this.#dirs, await this.#indexedDbHash.storeDataAsync( "dirs", db_entry ) );
		} catch( e ){
			throw new Error( "Failed to store IndexedDB", { cause: e } );
		}

		return cnt;
	}

	async add( dir_handle, gid = crypto.randomUUID() )
	{
		if( ! dir_handle ) return;
		
		await this.#addImages( [ { dirHandle: dir_handle, gid: gid } ] );
		this.#handler.ws_update_order();
	}

	async adds( handle_and_gid_array )
	{
		await this.#addImages( handle_and_gid_array );
		this.#handler.ws_update_order();
	}

	order( order )
	{
		if( order === undefined ) return [ ...this.#dirOrder ];

		this.#dirOrder = order;
		this.#imageTile.reorderGroups( order );
	
		this.#handler.ws_update_order();
	}

	getRootElement()
	{
		return this.#imageTile.getRootElement();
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

	reorderGroups( gid_order )
	{
		return this.#imageTile.reorderGroups( gid_order );
	}

	reCalcTiling( width, signal )
	{
		return this.#imageTile.reCalcTilingAsync( width, signal );
	}

	clearDatabase()
	{
		return this.#indexedDbHash.clearDbAsync();
	}
}