export default class MessageDialog
{
	#busy      = false;
	#okEnter   = false;
	#className;

	constructor( id = "ConfirmDialog", dialog )
	{

		let root;
		if( dialog ){
			this.html = dialog;
			root      = dialog;
		} else{
			this.html = document.createRange().createContextualFragment( `
				<dialog id="${id}">
					<div id="${id}-message" class="dialog-content"></div>
					<div class="dialog-actions">
						<button type="button" id="${id}-ok">OK</button>
						<button type="button" id="${id}-cancel" autofocus>キャンセル</button>
					</div>
				</dialog>
			`);
			root = this.html.firstElementChild;
		}

		this.domTree = {
			root   : root,
			message: this.html.querySelector( `#${id}-message` ) ?? null,
			ok     : this.html.querySelector( `#${id}-ok` ),
			cancel : this.html.querySelector( `#${id}-cancel` )
		};
		this.#className = this.domTree.root.className;

		this.domTree.root.addEventListener( "cancel", ( e ) => {
			if( this.#busy ) e.preventDefault();
		} );

		this.domTree.root.addEventListener( "keydown", ( e ) => {
			if( ! this.#okEnter ) return;
			
			if( ! e.isComposing && e.key === "Enter" ){
				this.domTree.ok.click();
			}
		} );
	}

	getRootElement()
	{
		return this.domTree.root;
	}

	#prepareToShow( messages, class_name )
	{
		this.domTree.root.className = this.#className;
		if( class_name ) this.domTree.root.classList.add( class_name );

		if( messages ){
			if( ! Array.isArray( messages ) ) messages = [ messages ];

			const fragment = document.createDocumentFragment();
			for( const node of messages ){
				if( typeof node === "string" ){
					const p = document.createElement( "p" );
					p.textContent = node;
					fragment.appendChild( p );
				} else if( node !== null && node !== undefined ){
					fragment.appendChild( node );
				}
			}
			this.domTree.message.replaceChildren( fragment );
		}

		this.domTree.cancel.hidden = false;

		this.domTree.ok.disabled     = false;
		this.domTree.cancel.disabled = false;

		this.domTree.ok.autofocus     = false;
		this.domTree.cancel.autofocus = false;

		return messages;
	}

	messageAsync( messages, class_name )
	{
		messages = this.#prepareToShow( messages, class_name );

		this.domTree.cancel.hidden = true;

		this.domTree.ok.autofocus = true;

		return new Promise( ( resolve ) => {
			const ok = () => {
				this.domTree.root.close();
			};

			this.domTree.root.addEventListener( "close", () => {
				this.domTree.ok.removeEventListener( "click", ok );
				resolve( true );
			}, { once: true } );

			this.domTree.ok.addEventListener( "click", ok );

			this.domTree.root.showModal();
		} );
	}

	confirmAsync( messages, class_name = "", options = {} )
	{
		messages = this.#prepareToShow( messages, class_name );

		if( options.focus !== "none" ){
			if( options.focus === "ok" ){
				this.domTree.ok.autofocus = true;
			} else{
				this.domTree.cancel.autofocus = true;
			}
		}

		return new Promise( ( resolve, reject ) => {
			let err;

			const ok = async () => {
				this.domTree.ok.disabled = true;
				this.domTree.cancel.disabled = true;

				const ok_enter = this.#okEnter;
				this.#okEnter = false;
				try{
					let r = true;
					if( options.handler ){
						this.#busy = true;
						//biome-ignore lint/suspicious/noAssignInExpressions: true/false/undefined
						if( ( r = await options.handler( messages ) ) === undefined ) return;
					}
					this.domTree.root.close( r ? "ok" : "cancel" );
				} catch( e ){
					this.domTree.root.close( "cancel" );
					err = e;
				} finally{
					this.#busy = false;
					this.#okEnter = ok_enter;
					this.domTree.ok.disabled = false;
					this.domTree.cancel.disabled = false;
				}
			};
			const cancel = () => {
				this.domTree.root.close( "cancel" );
			}

			this.domTree.root.addEventListener( "close", () => {
				this.#okEnter = false;

				this.domTree.ok.removeEventListener( "click", ok );
				this.domTree.cancel.removeEventListener( "click", cancel );

				if( err ){
					reject( err );
				} else{
					resolve( this.domTree.root.returnValue === "ok" );
				}
			}, { once: true } );

			if( options.enterToConfirm ) this.#okEnter = true;

			this.domTree.ok.addEventListener( "click", ok );
			this.domTree.cancel.addEventListener( "click", cancel );

			this.domTree.root.showModal();
		} );
	}
}
