
export default class IndexedDbHash extends EventTarget
{
	#name = null;
	#ver;
	#keys;
	constructor( ver, keys )
	{
		super();
		
		this.#ver  = ver;
		this.#keys = keys;
  	}

  	openAsync()
  	{
		if( this.#name === null ) throw new Error( "Database name not set" );

    	return new Promise( ( resolve, reject ) => {
      		const req = indexedDB.open( this.#name, this.#ver );

    	  	req.onupgradeneeded = ( e ) => {
	        	const db = req.result;

				for( const key of Array.from( db.objectStoreNames ) ){
        			db.deleteObjectStore( key );
    			}

				for( const key of this.#keys ){
					db.createObjectStore( key );
				}

				this.dispatchEvent(
					new CustomEvent( "idh_upgrade", {
						detail: {
							currentVersion : e.newVersion,
							previousVersion: e.oldVersion
						}
					} )
				);
      		};
      		req.onsuccess = () => resolve( req.result );
      		req.onerror   = () => reject( req.error );
    	} );
  	}

	close( db )
	{
		db.close();
	}

	switchDb( name )
	{
		if( name === null || name === undefined || name === "" ) throw new Error( "Database name required." );
		this.#name = name;
	}

	async #immediate( cb )
	{
		let db;
		try{
			db = await this.openAsync();
			return await cb( db );
		} finally{
			if( db ) db.close();
		}
	}

	async loadDataAsync( db, key, cb )
	{
		const data = {};

		await new Promise( ( resolve, reject ) => {
			const tx  = db.transaction( key, "readonly" );
			const req = tx.objectStore( key ).openCursor();
			req.onsuccess = ( e ) => {
				const cursor = e.target.result;
				if( cursor ){
					if( cb ){
						try {
							cb( cursor.key, cursor.value );
						} catch( e ){
							console.error( e );
						}
					} else{
						data[cursor.key] = cursor.value;
					}
					cursor.continue();
				}
			};
			req.onerror = () => reject( req.error );
			
			tx.oncomplete = resolve;
			tx.onerror    = () => reject( tx.error );
			tx.onabort    = tx.onerror;
		} );
		
		return cb ? null : data;
	}
	async loadDataImmediateAsync( key, dic )
	{
		return await this.#immediate( async ( db ) => {
			return await this.loadDataAsync( db, key, dic );
		} );
	}

	async saveDataAsync( db, key, dic )
	{
		await new Promise( ( resolve, reject ) => {
		  	const tx    = db.transaction( key, "readwrite" );
		  	const store = tx.objectStore( key );

		  	for( const id of Object.keys( dic ) ){
		    	store.put( dic[id], id );
		  	}

		  	tx.oncomplete = resolve;
		  	tx.onerror = () => reject( tx.error );
		  	tx.onabort = tx.onerror;
		} );

		return dic;
	}
	async saveDataImmediateAsync( key, dic )
	{
		return await this.#immediate( async ( db ) => {
			return await this.saveDataAsync( db, key, dic );
		} );
	}

	async removeDataAsync( db, key, id_arr )
	{
		await new Promise( ( resolve, reject ) => {
		  	const tx    = db.transaction( key, "readwrite" );
		  	const store = tx.objectStore( key );

		  	id_arr.forEach( ( id ) => { store.delete( id ) } );

		  	tx.oncomplete = resolve;
		  	tx.onerror = () => reject( tx.error );
		  	tx.onabort = tx.onerror;
		} );

	}
	async removeDataImmediateAsync( key, id_arr )
	{
		return await this.#immediate( async ( db ) => {
			return await this.removeDataAsync( db, key, id_arr );
		} );
	}

	async removeStoreAsync( db, key )
	{
		await new Promise( ( resolve, reject ) => {
			const tx    = db.transaction( key, "readwrite" );
			const store = tx.objectStore( key );

			store.clear();

			tx.oncomplete = resolve;
		  	tx.onerror = () => reject( tx.error );
		  	tx.onabort = tx.onerror;
		} );
	}
	async removeStoreImmediateAsync( key )
	{
		return await this.#immediate( async ( db ) => {
			return await this.removeStoreAsync( db, key );
		} );
	}

	async clearDbAsync()
	{
		const db = await this.openAsync();
		db.close();

		await new Promise( ( resolve, reject ) => {
		    const req = indexedDB.deleteDatabase( this.#name );

		    req.onsuccess = resolve;
		    req.onerror   = () => reject( req.error );
		    req.onblocked = () => reject( new Error( "Failed to delete db: Blocked" ) );
		} );
	}

	async findDbAsync( name )
	{
		const db_list = await indexedDB.databases();
		return db_list.some( ( db ) => db.name === name );
	}

	async getDbListAsync()
	{
		const db_list = await indexedDB.databases();
		return db_list.map( ( db ) => db.name );
	}
}
