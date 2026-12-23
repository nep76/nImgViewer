export default class Pipeline
{
	#abort  = null;
	#queue  = [];
	#job    = null;
	#worker = null;

	constructor( job )
	{
		this.#job = job;
	}

	async #workAsync()
	{
		this.#abort = new AbortController();
			
		try{
			while( this.#queue.length > 0 ){
				this.#abort.signal.throwIfAborted();

				const data = this.#queue.shift();
				await this.#job( data, this.#abort.signal );
			}
		} catch( e ){
			if( ! this.#abort.signal.aborted ) throw e;
		} finally{
			this.#queue.length = 0;
			this.#worker = null;
			this.#abort  = null;
		}
	}

	post( data ){
		this.#queue.push( data );
		if( ! this.#worker ) this.#worker = this.#workAsync();
	}

	abort()
	{
		this.#abort?.abort();
	}

	isBusyAsync()
	{
		return this.#worker;
	}
}
