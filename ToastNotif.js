const template = document.createElement( "template" );
template.innerHTML =  `
	<div class="toastnotif-progress" hidden>
		<progress class="toastnotif-progress-bar"></progress>
		<span class="toastnotif-progress-value"></span>
	</div>
	<div class="toastnotif-message">
		<p class="toastnotif-content"></p>
		<button type="button" class="toastnotif-ok" hidden>OK</button>
	</div>
`;

export default class ToastNotif extends HTMLElement {

	#init;
	#timerId;
	#promiseResolve;
	#lastProgress = Date.now();
	#domTree = {};

	connectedCallback()
	{
		if( this.#init ) return;
		this.#init = true;
		this.appendChild( template.content.cloneNode( true ) );

		this.#domTree = {
			content: this.querySelector( ".toastnotif-content" ),
			prog   : this.querySelector( ".toastnotif-progress" ),
			progbar: this.querySelector( ".toastnotif-progress-bar" ),
			progval: this.querySelector( ".toastnotif-progress-value" ),
			ok     : this.querySelector( ".toastnotif-ok" )
		};

		this.className = "toastnotif toastnotif-hide";
		this.hidden    = true;

		this.addEventListener( "transitionend", ( e ) => {
			if( e.currentTarget.classList.contains( "toastnotif-hide" ) ){
				e.currentTarget.hidden = true;
			}
		} );

		this.#domTree.ok.addEventListener( "click", () => {
			this.#close();
			if( this.#promiseResolve ){
				this.#promiseResolve();
				this.#promiseResolve = null;
			}
		} );
	}

	#close()
	{
		this.classList.replace( "toastnotif-show", "toastnotif-hide" );
		this.#timerId = null;
	}

	#show( text, interactive = false, progress = false, async = false )
	{
		let promise;

		if( this.#timerId ){
			if( async ) throw new Error( "An interactive notification is already in progress." );
			clearTimeout( this.#timerId );
		}

		this.#domTree.content.textContent = text;
		this.hidden = false;

		if( interactive ){
			this.#domTree.ok.hidden = false;
			if( async ) promise = new Promise( ( resolve ) => { this.#promiseResolve = resolve; } );
		} else{
			this.#domTree.ok.hidden = true;
			this.#timerId = setTimeout( () => this.#close(), 3000 );
		}

		this.#domTree.prog.hidden = ! progress;
		
		this.classList.replace( "toastnotif-hide", "toastnotif-show" );

		return promise;
	}

	show( text, interactive, async )
	{
		return this.#show( text, interactive, false, async );
	}
	
	showProgress( text, value, max, async )
	{
		const t = Date.now();

		if( t - this.#lastProgress >= 100 || value === 0 || max === value ){
			this.#domTree.progbar.max = max;
			this.#domTree.progbar.value = value;
			this.#domTree.progval.textContent = `${parseInt( value / max * 100, 10 )}%`;
			this.#lastProgress = t;
		}

		return this.#show( text, false, true, async );
	}

	hide()
	{
		if( this.#timerId ){
			clearTimeout( this.#timerId );
			this.#close();
		}
	}
}