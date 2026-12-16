class ImageTileJob
{
	static EXIT = Symbol( "ExitWorker" );

	#enqueue = {};
	#working = {};
	#running = {};

	#abort   = null;
	#queue   = [];
	#alive   = 0;
	#job     = null;

	constructor()
	{
		this.#clearPromise( this.#enqueue );
		this.#clearPromise( this.#working );
		this.#clearPromise( this.#running );
	}

	#makePromise( ctx )
	{
		ctx.promise = new Promise( ( r ) => { ctx.resolve = r } );
		return ctx.promise;
	}

	#clearPromise( ctx )
	{
		ctx.promise = null;
		ctx.resolve = null;
	}

	async start()
	{
		this.#alive++;

		if( this.#running.promise ) return;

		this.#makePromise( this.#running );
		this.#makePromise( this.#working );

		this.#abort   = new AbortController();

		while( ! this.#abort.signal.aborted ){
			const data = this.#queue.shift();

			if( data === undefined ){
				this.#working.resolve();
				this.#clearPromise( this.#working );
				await this.#makePromise( this.#queue );
				this.#makePromise( this.#working );
				continue;
			} else if( data === ImageTileJob.EXIT ){
				this.#alive--;
				if( ! this.#alive ) break;
				continue;
			}

			await this.#job( data );
		}

		if( this.#working.resolve ){
			this.#working.resolve();
		}
		this.#clearPromise( this.#working );

		this.#running.resolve();
		this.#clearPromise( this.#running );
	}

	job( cb )
	{
		this.#job = cb;
	}

	abort()
	{
		this.#abort?.abort();
	}

	enqueue( data )
	{
		this.#queue.push( data );
		if( this.#queue.resolve ){
			this.#queue.resolve();
			this.#queue.resolve = null;
		}
	}

	isWorking()
	{
		return this.#working.promise;
	}

	isRunning()
	{
		return this.#running.promise;
	}
}

export default class ImageTile extends EventTarget
{
	static requiredDbKeys = [ "thumbCache" ];

	static #sleep = ( ms ) => new Promise( resolve => setTimeout( resolve, ms ) );
	static #regex = /\.(avif|bmp|gif|jpe?g|png|svg|webp)$/i;

    constructor( idh, id )
    {
		super();

		this.idh = idh;

		this.galleryWidth = 0;
		this.galleryGap   = undefined;
		this.baseHeight   = 220;
		
        this.rootElement = document.createElement( "div" );
        this.rootElement.id = id;

		this.thumbWorkerPromise = null;

		this.job = {
			findImages: new ImageTileJob(),
			loadImage : new ImageTileJob(),
		};

		this.job.findImages.job( ( data ) => this.#jobFindImages( data ) );
		this.job.loadImage.job( ( data ) => this.#jobLoadImage( data ) );

		this.#init();
    }

    #init()
    {
		this.knownDirList   = [];

		this.groupInfo      = {};
		this.images         = [];
		this.thumbCache     = {};

		this.displayReady = true;
		this.displayIndex = 0;

		this.#initTilingContext( this );
    }

	#initTilingContext( dic ){
        dic.lineStart      = 0;
        dic.lineEnd        = 0;
        dic.totalLineWidth = 0;
        dic.imgsRatio      = [];
	}

	#updateGalleryWidth(){
		const gallery_style = getComputedStyle( this.rootElement );
		if( ! this.galleryGap && this.galleryGap !== 0 ){
			this.galleryGap = parseFloat( gallery_style.columnGap );
		}
    	this.galleryWidth = this.rootElement.clientWidth - parseFloat( gallery_style.paddingLeft ) - parseFloat( gallery_style.paddingRight );
	}

	async #jobFindImages( data )
	{
		const [dir_handle, gid, signal] = data;

		if( signal?.aborted || dir_handle === null ){
			this.job.findImages.enqueue( ImageTileJob.EXIT );
			this.job.loadImage.enqueue( [ null, signal ] );
			return;
		}

		const new_images = [];
		const imgs_cnt   = await this.#findImageFilesAsync( new_images, dir_handle, gid, signal );

		new_images.sort( ( a, b ) => {
			return a.relativePath.localeCompare( b.relativePath, undefined, {
				numeric: true,
				sensitivity: "base"
			} );
		} );

		this.groupInfo[gid] = {};
		this.groupInfo[gid].dirHandle = dir_handle;
		this.groupInfo[gid].entries   = imgs_cnt;

		this.images.push( ...new_images );

		this.rootElement.dispatchEvent( new CustomEvent( "it_findimages", {
			detail: {
				dirHandle: dir_handle,
				groupId: gid,
				imageCount: imgs_cnt,
				images: new_images
			}
		} ) );

		this.job.loadImage.enqueue( [ new_images, signal ] );
	}

	async #jobLoadImage( data )
	{
		const [images, signal] = data;

		if( signal?.aborted || images === null ){
			this.job.loadImage.enqueue( ImageTileJob.EXIT );
			return;
		}

		const maxjobs = Math.min( navigator.hardwareConcurrency || 4, 6 );
		let thumbdb = {};
		const cnt = {};

		await this.#workerPoolAsync( images, 0, maxjobs, async ( image ) => {
			if( signal?.aborted ) return true;

			try{
				image.ready    = false;
				image.fileObj  = null;
				image.url      = null;
				image.thumbKey = JSON.stringify({
					path   : image.relativePath,
					groupId: image.groupId
				});
				image.user     = {};

				image.getFileObjAsync = async () => { if( ! image.fileObj ) image.fileObj = await image.fileHandle.getFile(); };

				cnt[image.groupId] = ( cnt[image.groupId] ?? 0 ) + 1;

				image.element          = document.createElement( "img" );
				image.element.alt      = "";
				image.element.decoding = "async";
				image.element.title    = image.relativePath;
				image.element.dataset.groupId = image.groupId;
				image.element.style.contentVisibility = "auto";

				if( this.thumbCache[image.thumbKey] ){
					this.thumbCache[image.thumbKey].use = true;
					
					if( this.thumbCache[image.thumbKey].data.blob ){
						image.url = URL.createObjectURL( this.thumbCache[image.thumbKey].data.blob );

						if( this.thumbCache[image.thumbKey].data.width && this.thumbCache[image.thumbKey].data.height ){
							image.realWidth  = this.thumbCache[image.thumbKey].data.width;
							image.realHeight = this.thumbCache[image.thumbKey].data.height;
							image.ready      = true;
						}
					}
				}
				
				if( ! image.url ){
					await image.getFileObjAsync();
					image.url = URL.createObjectURL( image.fileObj );
				}

				image.element.height = this.baseHeight;

				//逆参照用
				image.element.imageTileObj = image;

				this.rootElement.dispatchEvent( new CustomEvent( "it_preloadimage", {
					detail: {
						image: image,
						dir: this.groupInfo[image.groupId].dirHandle,
						groupInfo: this.groupInfo[image.groupId],
						count: cnt[image.groupId]
					}
				} ) );
				
				return await new Promise( ( resolve, reject ) => {
					image.element.addEventListener( "load", async () => {
						try{
							image.realWidth  = image.element.naturalWidth;
							image.realHeight = image.element.naturalHeight;

							if( ! this.thumbCache[image.thumbKey] ){
								const [ blob, width, height ] = await this.#createThumbnailBlobAsync( image );

								thumbdb[image.thumbKey] = {
									done: false,
									blob: blob,
									width: width,
									height: height
								};
								this.thumbCache[image.thumbKey] = {
									use: true,
									data: thumbdb[image.thumbKey]
								};
								if( blob ){
									image.url = URL.createObjectURL( blob );
									image.element.src = image.url;
								}
							}

							image.ready = true;

							this.rootElement.dispatchEvent( new CustomEvent( "it_loadimage", {
								detail: {
									image: image,
									dir: this.groupInfo[image.groupId].dirHandle,
									groupInfo: this.groupInfo[image.groupId],
									count: cnt[image.groupId]
								}
							} ) );
							this.#displayImagesAsync();

							if( Object.keys( thumbdb ).length >= 10 ){
								const chunk = thumbdb;
								thumbdb = {};
								
								await this.idh.storeDataAsync( "thumbCache", chunk );
							}

							resolve( true );
						} catch( e ){
							reject( new Error( "Failed to create blob for image", { cause: e } ) );
						}
					}, { once: true } );

					image.element.addEventListener( "error", ( e ) => {
						reject( new Error ( `Failed to load image: ${e.target.src}` ) );
					}, { once: true } );
					
					image.element.src = image.url;
				} );
			} catch( e ){
				if( image.url ) URL.revokeObjectURL( image.url );
				
				let err = e;
				if( ! ( err instanceof Error ) ){
					err = new Error( "Image processing failed", { cause: e } );
				}
				err.image = image;

				throw err;
			}
		} ).catch( ( e ) => { console.error( e ) } );
		

		if( Object.keys( thumbdb ).length ) await this.idh.storeDataAsync( "thumbCache", thumbdb );
		
		this.#tiling_finish();
		this.#displayImagesAsync();
	}
		
	async loadThumbsFromDbAsync()
	{
		try {
			await this.idh.loadDataAsync( "thumbCache", ( key, value ) => {
				this.thumbCache[key] = {
					use  : false,
					data : value
				};
			} );
		} catch( e ){
			console.error( e );
		}
	}

	getRootElement()
	{
		return this.rootElement;
	}

	#tiling( image, ctx = this )
	{
		let cur_width = 0, cur_ratio = 0;

    	cur_ratio = this.baseHeight / image.realHeight;
    	cur_width = image.realWidth * cur_ratio;

    	if( this.galleryWidth < ( ctx.totalLineWidth + cur_width ) ){
    		const image_cnt  = ctx.lineEnd - ctx.lineStart;
			const gap_width  = ( image_cnt - 1 ) * this.galleryGap;
    		const zoom_ratio = ( this.galleryWidth - ( image_cnt - 1) * 2 ) / ctx.totalLineWidth;

			let line_gap = this.galleryWidth - gap_width;
    		for( let i = 0; i < image_cnt; i++ ){
				const image = this.images[ctx.lineStart + i];
				if( ! image ) break;

    			image.element.width  = ( image.realWidth  * ctx.imgsRatio[i] * zoom_ratio );
    			image.element.height = ( image.realHeight * ctx.imgsRatio[i] * zoom_ratio );

				line_gap -= image.element.width
    		}

			if( gap_width > 0 ) this.images[ctx.lineStart + image_cnt - 1].element.width += line_gap;
        
    		ctx.imgsRatio.length = 0;
    		ctx.totalLineWidth = 0;
    		ctx.lineStart = ctx.lineEnd;
    	}

    	ctx.totalLineWidth += cur_width;
    	ctx.imgsRatio.push( cur_ratio );

    	ctx.lineEnd++;
	}

	#tiling_finish( ctx = this )
	{
		for( let i = ctx.lineStart; i < ctx.lineEnd; i++ ){
			if( ! this.images[i] ) break;

    		this.images[i].element.width  = this.images[i].realWidth * ( this.baseHeight / this.images[i].realHeight );
    		this.images[i].element.height = this.baseHeight;
		}
	}

	async reCalcTilingAsync( signal )
	{
		if( ! this.images.length ) return;

		const ctx = {};

		this.#initTilingContext( ctx );
		this.#updateGalleryWidth();

		for( let i = 0; i < this.images.length && this.images[i].ready; i++ ){
			if( signal?.aborted ) return;

			this.#tiling( this.images[i], ctx );

			if( ( i + 1 ) % 100 === 0 ) await new Promise( requestAnimationFrame );
		}

		this.#tiling_finish( ctx );
	}

	async #workerPoolAsync( array, start_index, maxjobs, cb, signal )
	{
		let cur_idx       = start_index;
		const rm_idx_list = [];

		async function worker()
		{
			while( ! signal?.aborted ){
				const i = cur_idx;
				if( i >= array.length ) return;
				cur_idx++;
				
				try{
					if( ! await cb( array[i], signal ) ) rm_idx_list.push( i );
				} catch( e ){
					rm_idx_list.push( i );
					throw e;
				}
			}
		}

		const results = await Promise.allSettled(
			Array.from( { length: Math.min( maxjobs, array.length ) }, () => worker() )
		);

		if( rm_idx_list.length ){
			rm_idx_list.sort( ( a, b ) => a - b );

			let write_pos = rm_idx_list[0], read_pos = write_pos + 1;

			for( let rm_idx = 1; rm_idx < rm_idx_list.length; rm_idx++ ){
				while( read_pos < rm_idx_list[rm_idx] ) array[write_pos++] = array[read_pos++];
				read_pos++;
			}

			while( read_pos < array.length ){
     		   array[write_pos++] = array[read_pos++];
    		}

			array.length = write_pos;
		}

		const errs = results.filter( ( r ) => { return r.status === "rejected" } );
		if( errs.length ){
			throw new Error( "ImageTileWorkerPoolFailed", { cause: errs[0].reason } );
		}

		return cur_idx - start_index;
	}

	async #findImageFilesAsync( array, dir_handle, gid, signal, path_prefix = "" ){
		const cur_path = path_prefix ? `${path_prefix}/${dir_handle.name}` : dir_handle.name;

		let found = false;
		
		await this.#workerPoolAsync( this.knownDirList, 0, 20, async ( chkdir, signal ) => {
			if( ! found && ! signal?.aborted ){
				if( await chkdir.isSameEntry( dir_handle ) ) found = true;
			}
			return true;
		}, signal );

		if( found ){
			this.rootElement.dispatchEvent( new CustomEvent( "it_knowndir", {
				detail: {
					dir: dir_handle,
					id: gid
				}
			} ) );
			return 0;
		}

		this.knownDirList.push( dir_handle );

		let cnt = 0;
		for await ( const [name, handle] of dir_handle.entries() ){
			if( signal?.aborted ){
				return 0;
    		} else if( handle.kind === "directory" ){
    		  	cnt += await this.#findImageFilesAsync( array, handle, gid, signal, cur_path );
    		  	continue;
    		} else if( handle.kind !== "file" ){
    		  	continue;
    		}

    		if( ImageTile.#regex.test( name ) ){
				array.push( {
					relativePath: `${cur_path}/${handle.name}`,
					dirHandle   : dir_handle,
					fileHandle  : handle,
					groupId     : gid,
					ready       : false
				} );
				cnt++;
			}
		}

		return cnt;
	}

	async #createThumbnailBlobAsync( image )
	{
		const ratio  = ( this.baseHeight * 2 ) / image.element.naturalHeight;

		if( ratio < 1 ){
			const canvas = document.createElement( "canvas" );
			const ctx    = canvas.getContext( "2d" );

			await image.element.decode();

			canvas.width  = image.element.naturalWidth * ratio;
			canvas.height = image.element.naturalHeight * ratio;

			ctx.drawImage( image.element, 0, 0, canvas.width, canvas.height );

			const blob = await new Promise( ( resolve, reject ) => {
				canvas.toBlob( ( b ) => {
					if( b ){
						resolve( b );
					} else{
						reject( new Error( `Failed to create thumbname for ${image.url}` ) );
					}
				}, "image/png", 0.8 );
			} );

			return [ blob, canvas.width, canvas.height ];
		}
		return [ null, image.element.naturalWidth, image.element.naturalHeight ];
	}

	createThumbnails( signal )
	{
		if( this.thumbWorkerPromise ) return;

		this.thumbWorkerPromise = ( async () => {
			let thumbdb = {};

			const t_base_height = this.baseHeight * 2;

			await this.waitForParseImages();

			while( ! signal?.aborted ){
				const pending = [];

				await this.waitForParseImages();

				for( let i = 0; i < this.images.length; i++ ){
					if( this.thumbCache[this.images[i].thumbKey] && ( ! this.thumbCache[this.images[i].thumbKey].data.done ) ){
						pending.push( this.images[i] );
					}
				}

				if( ! pending.length ) break;

				await ImageTile.#sleep( 100 );
				
				await this.#workerPoolAsync( pending, 0, 4, async ( image, sig ) => {
					await this.waitForParseImages();

					if( sig?.aborted || ( ! image.ready ) ) return true;

					if( ! image.fileObj ) await image.getFileObjAsync();
					const bitmap = await createImageBitmap( image.fileObj );
					try{
						const ratio  = t_base_height / bitmap.height;
						let blob;

						if( ratio < 1 ){	
							const target_width  = Math.round( bitmap.width * ratio );
							const target_height = Math.round( bitmap.height * ratio );
							let canvas_width    = bitmap.width;
							let canvas_height   = bitmap.height;
							let canvas_index    = 0;
							let source          = bitmap;

							const canvas_arr = [
								{ canvas: document.createElement( "canvas" ), ctx: null	},
								{ canvas: document.createElement( "canvas" ), ctx: null	}
							];

							for( let i = 0; i < 2; i++ ){
								canvas_arr[i].ctx = canvas_arr[i].canvas.getContext( "2d" );
								canvas_arr[i].ctx.imageSmoothingEnabled = true;
								canvas_arr[i].ctx.imageSmoothingQuality = "high";
							}

							while( ( canvas_height *= 0.5 ) > target_height ){
								canvas_width *= 0.5
								canvas_arr[canvas_index].canvas.width  = canvas_width;
								canvas_arr[canvas_index].canvas.height = canvas_height;
								canvas_arr[canvas_index].ctx.drawImage(
									source, 0, 0, canvas_width, canvas_height
								);
								source = canvas_arr[canvas_index].canvas;
								canvas_index = 1 - canvas_index;
							}

							canvas_arr[canvas_index].canvas.width  = target_width;
							canvas_arr[canvas_index].canvas.height = target_height;
							canvas_arr[canvas_index].ctx.drawImage(
								source, 0, 0, target_width, target_height
							);

							blob = await new Promise( ( resolve, reject ) => {
								canvas_arr[canvas_index].canvas.toBlob( ( b ) => {
									if( b ){
										resolve( b );
									} else{
										console.error("canvas.toBlob failed", {
											canvas_width: canvas_width,
											canvas_height: canvas_height,
											target_width: target_width,
											target_height: target_height,
											url: image.url
										});
										reject( new Error( `Failed to create thumbname for ${image.url}` ) );
									}
								}, "image/png", 0.8 );
							} );

							image.element.src = URL.createObjectURL( blob );

							URL.revokeObjectURL( image.url );
							image.url = image.element.src;
						}

						this.thumbCache[image.thumbKey].data.done = true;
						this.thumbCache[image.thumbKey].data.blob = blob;
						thumbdb[image.thumbKey] = this.thumbCache[image.thumbKey].data;

						if( Object.keys( thumbdb ).length >= 10 ){
							const chunk = thumbdb;
							thumbdb = {};
							await this.idh.storeDataAsync( "thumbCache", chunk );
						}
					} finally{
						bitmap.close();
					}
					return true;
				}, signal ).catch( ( e ) => { console.error( e ) } );

				if( Object.keys( thumbdb ).length ){
					await this.idh.storeDataAsync( "thumbCache", thumbdb );
				}
			}
		} )().finally( () => {
			this.thumbWorkerPromise = null;
		} );
	}

	async #displayImagesAsync( cnt = 0 )
	{
		if( ! this.displayReady ) return;

		//const recalc      = cnt === 0;
		this.displayReady = false;

		this.#updateGalleryWidth();

		try{
			while( this.images[this.displayIndex]?.ready ){
				const image = this.images[this.displayIndex];

				this.#tiling( image );
				this.rootElement.appendChild( image.element );

				this.displayIndex++;

				//if( ++cnt % 10  === 0 ) await this.reCalcTilingAsync();
				if( ++cnt % 100 === 0 ) await new Promise( requestAnimationFrame );
			}
		} finally{
			this.displayReady = true;

			if( this.images[this.displayIndex]?.ready ){
				this.#displayImagesAsync( cnt );
			}

			//if( recalc ) await this.reCalcTilingAsync();
		}
	}

    async addImagesByDirHandlesAsync( dirs, signal )
    {
		this.job.findImages.start();
		this.job.loadImage.start();

		for( const dir of dirs ){
			this.job.findImages.enqueue( [ dir[0], dir[1], signal ] );
		}
		this.job.findImages.enqueue( [ null, null, signal ] );
    }

	async cleanupThumbnailsAsync()
	{
		const trash = [];
		
		for( const key of Object.keys( this.thumbCache ) ){
			if( ! this.thumbCache[key].use ) trash.push( key );
		}

		await this.idh.removeDataAsync( "thumbCache", trash );
		for( const key of trash ){
			delete this.thumbCache[key];
		}
	}

	async clearThumbnailsAsync()
	{
		await this.idh.removeStoreAsync( "thumbCache" );
	}

	waitForParseImages()
	{
		const find_images = this.job.findImages.isRunning();
		const load_image  = this.job.loadImage.isRunning();

		if( find_images || load_image ){
			return Promise.all( [ find_images, load_image ] );
		} else{
			return null;
		}
	}

	waitForCreateThumbnails()
	{
		return this.thumbWorkerPromise;
	}

    clear()
    {
        this.rootElement.replaceChildren();

		for( const image of this.images ) {
	  		if( image.url ) URL.revokeObjectURL( image.url );
		}

        this.#init();
    }

	getImagesCount()
	{
		return this.images.length;
	}

	getGroupInfo( gid )
	{
		return this.groupInfo[gid];
	}

	reorderGroups( gid_order )
	{
		if( ! this.images.length ) return;

		const order = {};
		gid_order.forEach( ( gid, index ) => { order[gid] = index; } );

		this.images.sort( ( a, b ) =>
			( order[a.groupId] ?? Number.MAX_SAFE_INTEGER ) - ( order[b.groupId] ?? Number.MAX_SAFE_INTEGER )
		);

		const fragment = document.createDocumentFragment();
		let ready_count = 0;

		for( let i = 0; i < this.images.length; i++ ){
			const img = this.images[i];
			if( img.element ){
				img.element.dataset.index = i;
				if( img.ready ){
					fragment.appendChild( img.element );
					ready_count++;
				}
			}
		}

		this.rootElement.replaceChildren( fragment );
		this.displayIndex = ready_count;
	}

    addEventListener( event, cb, flags )
    {
        this.rootElement.addEventListener( event, cb, flags );
    }

    removeEventListener( event, cb, flags )
    {
        this.rootElement.removeEventListener( event, cb, flags );
    }
}
