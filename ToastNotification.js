
export default class ToastNotification {

    constructor()
    {
		this.timerId  = null;
		this.promiseResolve = null;
		this.lastProgress = Date.now();

		this.html    = document.createRange().createContextualFragment( `
			<div id="ToastNotification" class="ToastNotification-hide" hidden>
				<div id="ToastNotification-progress" hidden>
					<progress id="ToastNotification-progress-bar"></progress>
					<span id="ToastNotification-progress-value"></span>
				</div>
				<div id="ToastNotification-message">
					<p id="ToastNotification-content"></p>
					<button type="button" id="ToastNotification-ok" hidden>OK</button>
				</div>
			</div>
		` );

		this.domTree = {
			root:    this.html.firstElementChild,
			content: this.html.querySelector( "#ToastNotification-content" ),
			prog   : this.html.querySelector( "#ToastNotification-progress" ),
			progbar: this.html.querySelector( "#ToastNotification-progress-bar" ),
			progval: this.html.querySelector( "#ToastNotification-progress-value" ),
			ok     : this.html.querySelector( "#ToastNotification-ok" )
		};

		this.domTree.root.addEventListener( "transitionend", ( e ) => {
			if( e.currentTarget.classList.contains( "ToastNotification-hide" ) ){
				e.currentTarget.hidden = true;
			}
		} );

		this.domTree.ok.addEventListener( "click", () => {
			this.#close();
			if( this.promiseResolve ){
				this.promiseResolve();
				this.promiseResolve = null;
			}
		} );
    }

	#close()
	{
		this.domTree.root.classList.replace( "ToastNotification-show", "ToastNotification-hide" );
		this.timerId = null;
	}

	getRootElement()
	{
		return this.domTree.root;
	}

	#show( text, interactive = false, progress = false, async = false )
	{
		let promise;

		if( this.timerId ){
			if( async ) throw new Error( "An interactive notification is already in progress." );
			clearTimeout( this.timerId );
		}

		this.domTree.content.textContent = text;
		this.domTree.root.hidden = false;

		if( interactive ){
			this.domTree.ok.hidden = false;
			if( async ) promise = new Promise( ( resolve ) => { this.promiseResolve = resolve; } );
		} else{
			this.domTree.ok.hidden = true;
			this.timerId = setTimeout( () => this.#close(), 3000 );
		}

		this.domTree.prog.hidden = ! progress;
		
		this.domTree.root.classList.replace( "ToastNotification-hide", "ToastNotification-show" );

		return promise;
	}

	show( text, interactive, async )
	{
		return this.#show( text, interactive, false, async );
	}
	
	showProgress( text, value, max, async )
	{
		const t = Date.now();

		if( t - this.lastProgress >= 100 || value === 0 || max === value ){
			this.domTree.progbar.max = max;
			this.domTree.progbar.value = value;
			this.domTree.progval.textContent = `${parseInt( value / max * 100, 10 )}%`;
			this.lastProgress = t;
		}

		return this.#show( text, false, true, async );
	}

	hide()
	{
		if( this.timerId ){
			clearTimeout( this.timerId );
			this.#close();
		}
	}
}