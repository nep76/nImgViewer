/**
 * @typedef {Object} Image
 * @property {Object} user
 * @property {string} relativePath
 * @property {FileSystemDirectoryHandle} dirHandle
 * @property {FileSystemFileHandle} fileHandle
 * @property {string} groupId
 * @property {boolean} ready
 * @property {File} fileObj
 * @property {string} url
 * @property {string} thumbKey
 * @property {() => Promise<void>} getFileObjAsync
 * @property {HTMLImageElement} element
 */

import Pipeline from "./Pipeline.js";

export default class ImageTile
{
	static requiredDbKeys = [ "thumbCache" ];

	static #sleep = ( ms ) => new Promise( resolve => setTimeout( resolve, ms ) );
	static #regex = /\.(avif|bmp|gif|jpe?g|png|svg|webp)$/i;

    constructor( idh, id )
    {
		this.idh = idh;

		this.galleryWidth = 0;
		this.galleryStyle = {};
		this.baseHeight   = 220;
		
        this.rootElement    = document.createElement( "div" );
        this.rootElement.id = id;

		this.thumbWorkerPromise  = null;

		this.job = {
			findImages: new Pipeline( ( data, signal ) => this.#jobFindImagesAsync( data, signal ) ),
			loadImage : new Pipeline( ( data, signal ) => this.#jobLoadImageAsync( data, signal ) ),
		};

		this.#init();
    }

    #init()
    {
		this.knownDirList   = [];

		this.groupInfo      = {};

		/** @type {ImageTileImage[]} */
		this.images         = [];
		this.thumbCache     = {};

		this.pendingReorder = null;
		this.displayReady   = true;
		this.displayIndex   = 0;
		this.displayContext = {};
		this.#initTilingContext( this.displayContext );
    }

	#initTilingContext( dic ){
        dic.lineStart      = 0;
        dic.lineEnd        = 0;
        dic.totalLineWidth = 0;
        dic.imgsRatio      = [];
		dic.whBuffer       = [];
	}

	#updateGalleryWidth( width )
	{
		if( ! this.galleryStyle.gap ){
			const gallery_style = getComputedStyle( this.rootElement );

			this.galleryStyle.gap          = parseFloat( gallery_style.columnGap ) || 0;
			this.galleryStyle.paddingLeft  = parseFloat( gallery_style.paddingLeft );
			this.galleryStyle.paddingRight = parseFloat( gallery_style.paddingRight );
		}
		
		if( ! this.galleryWidth && ! width ){
			width = this.rootElement.getBoundingClientRect().width;
		}
		
		if( width ){
			this.galleryWidth = width - this.galleryStyle.paddingLeft - this.galleryStyle.paddingRight;
		}
	}

	async #jobFindImagesAsync( data )
	{
		const [dir_handle, gid, signal] = data;

		
		this.rootElement.dispatchEvent( new CustomEvent( "it_findimages", {
			detail: {
				dir: dir_handle,
				groupId: gid,
			}
		} ) );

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

		this.rootElement.dispatchEvent( new CustomEvent( "it_foundimages", {
			detail: {
				dir: dir_handle,
				groupId: gid,
				imageCount: imgs_cnt,
				images: new_images
			}
		} ) );

		this.job.loadImage.post( [ new_images, signal ] );
	}

	async #jobLoadImageAsync( data )
	{
		const [images, signal] = data;

		const maxjobs = Math.min( navigator.hardwareConcurrency || 4, 6 );
		let idb;
		let thumbdb = {};
		const cnt = {};

		try{
			idb = await this.idh.openAsync();
			
			await this.#workerPoolAsync( images, 0, maxjobs,
				/**
				 * @param {ImageTileImage} image
				 */
				async ( image ) => {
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
					//image.element.title    = image.relativePath;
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

								this.#displayImagesAsync();
							}
						}
					}
					
					if( ! image.url ){
						await image.getFileObjAsync();
						image.url = URL.createObjectURL( image.fileObj );
					}
					
					return await new Promise( ( resolve, reject ) => {
						const clean_handlers = () => {
							image.element.removeEventListener( "load", load_handler );
							image.element.removeEventListener( "error", error_handler );
							signal?.removeEventListener( "abort", abort_handler );
						};
						const abort_handler = () => {
							clean_handlers();
							resolve( false );
						};
						const error_handler = ( e ) => {
							clean_handlers();
							reject( new Error ( `Failed to load image: ${e.target.src}` ) );
						};
						const load_handler =  async () => {
							clean_handlers();

							if( signal?.aborted ){
								resolve( false );
								return;
							}
							try{
								image.realWidth  = image.element.naturalWidth;
								image.realHeight = image.element.naturalHeight;

								if( ! this.thumbCache[image.thumbKey] ){
									const [ success, blob, width, height ] = await this.#createTemporaryThumbAsync( image );
									if( signal?.aborted ){
										resolve( false );
										return;
									}
									
									if( success ){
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
											URL.revokeObjectURL( image.url );
											image.url = URL.createObjectURL( blob );
											image.element.src = image.url;
										}

										if( Object.keys( thumbdb ).length >= 10 ){
											const chunk = thumbdb;
											thumbdb = {};
											
											await this.idh.saveDataAsync( idb, "thumbCache", chunk );
										}
									} else{
										console.error( blob );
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

								resolve( true );
							} catch( e ){
								reject( new Error( "Failed to create blob for image", { cause: e } ) );
							}
						};
						image.element.addEventListener( "load", load_handler );
						image.element.addEventListener( "error", error_handler );
						signal?.addEventListener( "abort", abort_handler );

						if( signal?.aborted ){
							abort_handler();
							return;
						}
						
						this.rootElement.dispatchEvent( new CustomEvent( "it_preloadimage", {
							detail: {
								image: image,
								dir: this.groupInfo[image.groupId].dirHandle,
								groupInfo: this.groupInfo[image.groupId],
								count: cnt[image.groupId]
							}
						} ) );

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
			} );
		
			if( Object.keys( thumbdb ).length ){
				await this.idh.saveDataAsync( idb, "thumbCache", thumbdb );
			}
		} finally{
			if( idb ) idb.close();
		}

		this.#tiling_finish();
		this.#tiling_apply();
		this.#displayImagesAsync();
	}
		
	async loadThumbsFromDbAsync()
	{
		try {
			await this.idh.loadDataImmediateAsync( "thumbCache", ( key, value ) => {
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

	#tiling( image, ctx = this.displayContext )
	{
		let cur_width = 0, cur_ratio = 0;

    	cur_ratio = this.baseHeight / image.realHeight;
    	cur_width = image.realWidth * cur_ratio;

    	if( this.galleryWidth < ( ctx.totalLineWidth + cur_width ) ){
    		const image_cnt  = ctx.lineEnd - ctx.lineStart;
			const gap_width  = ( image_cnt - 1 ) * this.galleryStyle.gap;
    		const zoom_ratio = ( this.galleryWidth - gap_width ) / ctx.totalLineWidth;

			let line_gap = this.galleryWidth - gap_width;
			let new_width, new_height;

    		for( let i = 0; i < image_cnt; i++ ){
				const image = this.images[ctx.lineStart + i];

				new_width  = Math.round( image.realWidth  * ctx.imgsRatio[i] * zoom_ratio );
				new_height = Math.round( image.realHeight * ctx.imgsRatio[i] * zoom_ratio );

				ctx.whBuffer.push( [ ctx.lineStart + i, new_width, new_height] );
				line_gap -= new_width;
    		}

			if( gap_width > 0 ) ctx.whBuffer[ctx.whBuffer.length - 1][1] += line_gap;

    		ctx.imgsRatio.length = 0;
    		ctx.totalLineWidth = 0;
    		ctx.lineStart = ctx.lineEnd;
    	}

    	ctx.totalLineWidth += cur_width;
    	ctx.imgsRatio.push( cur_ratio );

    	ctx.lineEnd++;
	}

	#tiling_finish( ctx = this.displayContext )
	{
		for( let i = ctx.lineStart; i < ctx.lineEnd; i++ ){
			if( ! this.images[i] ) break;

    		ctx.whBuffer.push( [
				i,
				Math.round( this.images[i].realWidth * this.baseHeight / this.images[i].realHeight ),
	    		this.baseHeight
			] );
		}
	}

	#tiling_apply( ctx = this.displayContext )
	{
		let i, image;
		for( i = 0; i < ctx.whBuffer.length; i++ ){
			image = this.images[ctx.whBuffer[i][0]];
			image.element.width  = ctx.whBuffer[i][1];
			image.element.height = ctx.whBuffer[i][2];
			image.element.style.containIntrinsicSize = `${ctx.whBuffer[i][1]}px ${ctx.whBuffer[i][2]}px`;
		}
		ctx.whBuffer.splice( 0, i );;
	}

	async reCalcTilingAsync( width, signal )
	{
		if( ! this.images.length ) return;

		const ctx = {};

		this.#initTilingContext( ctx );
		this.#updateGalleryWidth( width );

		let cts_start = Date.now();
		
		for( let i = 0; this.images[i]?.ready; i++ ){
			if( signal?.aborted ) return;

			this.#tiling( this.images[i], ctx );

			if( Date.now() - cts_start >= 8 ){
				this.#tiling_apply( ctx );
				await new Promise( requestAnimationFrame );
				cts_start = Date.now();
			}
		}

		this.#tiling_finish( ctx );
		this.#tiling_apply( ctx );

		this.displayContext = ctx;
	}

	/**
	 * @template T
	 * @param {T[]} array
	 * @param {number} start_index
	 * @param {number} maxjobs
	 * @param {(item: T) => Promise<void>} cb
	 * @return {Number}
	 */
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

	async #createTemporaryThumbAsync( image )
	{
		let r = true;
		const ratio  = ( this.baseHeight * 2 ) / image.realHeight;

		if( ratio < 1 ){
			const width  = Math.round( image.realWidth  * ratio );
			const height = Math.round( image.realHeight * ratio );
			const canvas = new OffscreenCanvas( width, height );

			canvas.getContext( "2d" ).drawImage( image.element, 0, 0, width, height );
			
			const blob = await canvas.convertToBlob( { type: "image/png" } ).catch( ( e ) => {
				r = false;
				return new Error( `Failed to create thumbnail for ${image.url}`, { cause: e } );
			} );

			return [ r, blob, width, height ];
		}
		return [ r, null, image.realWidth, image.realHeight ];
	}

	createThumbnails( signal )
	{
		if( this.thumbWorkerPromise ) return;

		this.thumbWorkerPromise = ( async () => {
			const failed_image = new Map;
			const t_base_height = this.baseHeight * 2;
			let thumbdb = {};

			await this.waitForParseImagesAsync();

			while( ! signal?.aborted ){
				const pending = [];

				await this.waitForParseImagesAsync();

				for( let i = 0; i < this.images.length; i++ ){
					if(
						this.thumbCache[this.images[i].thumbKey] &&
						( ! this.thumbCache[this.images[i].thumbKey].data.done ) &&
						! failed_image.has( this.images[i] )
					){
						pending.push( this.images[i] );
					}
				}

				if( ! pending.length ) break;

				await ImageTile.#sleep( 100 );
				
				await this.#workerPoolAsync( pending, 0, 4, async ( image, sig ) => {
					await this.waitForParseImagesAsync();

					if( sig?.aborted || ( ! image.ready ) ) return true;

					if( ! image.fileObj ) await image.getFileObjAsync();
					
					let bitmap;
					try{
						bitmap = await createImageBitmap( image.fileObj )

						const ratio = t_base_height / bitmap.height;
						let blob;

						if( ratio < 1 ){	
							const target_width  = Math.round( bitmap.width * ratio );
							const target_height = Math.round( bitmap.height * ratio );
							let canvas_width    = bitmap.width;
							let canvas_height   = bitmap.height;
							let canvas_index    = 0;
							let source          = bitmap;

							const canvas_arr = [
								{ canvas: new OffscreenCanvas( 0, 0 ), ctx: null },
								{ canvas: new OffscreenCanvas( 0, 0 ), ctx: null }
							];

							canvas_arr[0].ctx = canvas_arr[0].canvas.getContext( "2d" );
							canvas_arr[0].ctx.imageSmoothingEnabled = true;
							canvas_arr[0].ctx.imageSmoothingQuality = "high";

							canvas_arr[1].ctx = canvas_arr[1].canvas.getContext( "2d" );
							canvas_arr[1].ctx.imageSmoothingEnabled = true;
							canvas_arr[1].ctx.imageSmoothingQuality = "high";

							// biome-ignore lint/suspicious/noAssignInExpressions: 多段サムネイル
							while( ( canvas_height *= 0.5 ) > target_height ){
								canvas_width *= 0.5

								await new Promise( r => setTimeout( r, 0 ) );
								if( sig?.aborted ) return;

								canvas_arr[canvas_index].canvas.width  = canvas_width;
								canvas_arr[canvas_index].canvas.height = canvas_height;
								canvas_arr[canvas_index].ctx.drawImage(
									source, 0, 0, canvas_width, canvas_height
								);
								source = canvas_arr[canvas_index].canvas;
								canvas_index = 1 - canvas_index;
							}

							await new Promise( r => setTimeout( r, 0 ) );
							if( sig?.aborted ) return;

							canvas_arr[canvas_index].canvas.width  = target_width;
							canvas_arr[canvas_index].canvas.height = target_height;
							canvas_arr[canvas_index].ctx.drawImage(
								source, 0, 0, target_width, target_height
							);

							blob = await canvas_arr[canvas_index].canvas.convertToBlob( { type: "image/png" } ).catch( ( e ) => {
								console.error("canvas.convertToBlob failed", {
									canvas_width: canvas_width,
									canvas_height: canvas_height,
									target_width: target_width,
									target_height: target_height,
									url: image.url
								});
								throw new Error( `Failed to create thumbnail for ${image.url}`, { cause: e } );
							} );

							URL.revokeObjectURL( image.url );
							image.url = URL.createObjectURL( blob );
							image.element.src = image.url;
						}

						this.thumbCache[image.thumbKey].data.done = true;
						this.thumbCache[image.thumbKey].data.blob = blob;
						thumbdb[image.thumbKey] = this.thumbCache[image.thumbKey].data;

						if( Object.keys( thumbdb ).length >= 10 ){
							const chunk = thumbdb;
							thumbdb = {};
							await this.idh.saveDataImmediateAsync( "thumbCache", chunk );
						}
					} catch( e ){
						failed_image.set( image, true );
						console.error( e );
					} finally{
						if( bitmap ) bitmap.close();
					}
					return true;
				}, signal ).catch( ( e ) => { console.error( e ) } );

				if( Object.keys( thumbdb ).length ){
					await this.idh.saveDataImmediateAsync( "thumbCache", thumbdb );
				}
			}
		} )().finally( () => {
			this.thumbWorkerPromise = null;
		} );
	}

	async #displayImagesAsync( cnt = 0 )
	{
		if( ! this.displayReady ) return;

		this.displayReady = false;

		this.#updateGalleryWidth();

		let append_index = this.displayIndex;
		try{
			let cts_start = Date.now();

			while( this.images[this.displayIndex]?.ready ){
				const image = this.images[this.displayIndex++];

				this.#tiling( image );

				if( Date.now() - cts_start >= 8 ){
					this.#tiling_apply();
					while( append_index < this.displayIndex ){
						this.rootElement.appendChild( this.images[append_index++].element );
					}

					await new Promise( requestAnimationFrame );
					if( this.pendingReorder ){
						await this.#reorderAsync( this.pendingReorder );
						this.pendingReorder = null;
					}
					cts_start = Date.now();
				}
			}
		} finally{
			this.#tiling_apply();
			while( append_index < this.displayIndex ){
				this.rootElement.appendChild( this.images[append_index++].element );
			}

			if( this.pendingReorder ){
				await this.#reorderAsync( this.pendingReorder );
				this.pendingReorder = null;
			}

			this.displayReady = true;

			if( this.images[this.displayIndex]?.ready ){
				this.#displayImagesAsync( cnt );
			}
		}
	}

    addImagesByDirHandles( dirs, signal )
    {
		if( dirs ){
			this.rootElement.dispatchEvent( new CustomEvent( "it_add", {
				detail: {
					dirs: dirs
				}
			} ) );
			for( const dir of dirs ){
				this.job.findImages.post( [ dir.dirHandle, dir.gid, signal ] );
			}
		}
    }

	async cleanupThumbnailsAsync()
	{
		const trash = [];
		
		for( const key of Object.keys( this.thumbCache ) ){
			if( ! this.thumbCache[key].use ){
				delete this.thumbCache[key];
				trash.push( key );
			}
		}

		await this.idh.removeDataImmediateAsync( "thumbCache", trash );
	}

	async clearThumbnailsAsync()
	{
		await this.idh.removeStoreImmediateAsync( "thumbCache" );
	}

	waitForParseImagesAsync()
	{
		const find_images = this.job.findImages.isBusyAsync();
		const load_image  = this.job.loadImage.isBusyAsync();

		if( find_images || load_image ){
			return Promise.all( [ find_images, load_image ] );
		} else{
			return null;
		}
	}

	waitForCreateThumbnailsAsync()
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

	async #reorderAsync( gid_order )
	{
		if( ! this.images.length ) return;

		const order = {};
		gid_order.forEach( ( gid, index ) => { order[gid] = index; } );

		this.images.sort( ( a, b ) =>
			( order[a.groupId] ?? Number.MAX_SAFE_INTEGER ) - ( order[b.groupId] ?? Number.MAX_SAFE_INTEGER )
		);

		const fragment = document.createDocumentFragment();

		let i;
		for( i = 0; i < this.images.length; i++ ){
			if( this.images[i].ready ){
				fragment.appendChild( this.images[i].element );
			} else{
				break;
			}
		}
		this.displayIndex = i;
		this.rootElement.replaceChildren( fragment );

		await this.reCalcTilingAsync()

		this.rootElement.dispatchEvent( new CustomEvent( "it_sort_complete" ) );
	}

	async reorderGroupsAsync( gid_order )
	{
		if( ! this.displayReady ){
			this.pendingReorder = gid_order;
		} else{
			await this.#reorderAsync( gid_order );
		}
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
