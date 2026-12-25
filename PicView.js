
export default class PicView {

	#zoomSliderMin = 0;
	#zoomSliderMax = 1000;

	constructor( w = window )
	{
		this.window = w;
		this.user = {};

		this.moveHandler = null;

		this.fit = true;
		this.zoomRaf = null;

		this.zoomMin = 5;
		this.zoomMax = 1600;
		
		this.focusRatioX = 0;
		this.focusRatioY = 0;

		this.grabbing       = false;
		this.grabStartCoord = [ 0, 0 ];
		this.grabScrollBase = [ 0, 0 ];
		this.grabOffsetBase = [ 0, 0 ];
		this.disableClick   = false;

		this.lastOffset = [ 0, 0 ];

		this.html = this.window.document.createRange().createContextualFragment( `
			<dialog id="picview">
				<div id="picview-ctrl">
					<input type="checkbox" class="picview-icon" id="picview-grayscale" title="グレースケール"><label for="picview-grayscale">グレースケール</label>
					<input type="checkbox" class="picview-icon" id="picview-flip-x" title="左右反転"><label for="picview-flip-x">左右反転</label>
					<input type="checkbox" class="picview-icon" id="picview-flip-y" title="上下反転"><label for="picview-flip-y">上下反転</label>
					<input type="range" id="picview-zoom">
					<label for="picview-zoom">ズーム</label> <span id="picview-zoom-num"></span>
					<button type="button"  class="picview-icon" id="picview-pip" title="ピクチャインピクチャ" aria-label="画像をピクチャインピクチャで開く">PiP</button>
					<button type="button" id="picview-close" title="閉じる" aria-label="ビューワーを閉じる" autofocus>✕</button>
				</div>
				<div id="picview-disp">
					<button type="button" class="picview-icon" id="picview-prev" title="前へ" disabled>前へ</button>
					<div id="picview-scrl" draggable="false">
						<img id="picview-image" draggable="false">
					</div>
					<button type="button" class="picview-icon" id="picview-next" title="次へ" disabled>次へ</button>
				</div>
			</dialog>
		` );

		this.domTree = {
			root : this.html.firstElementChild,
		  	ctrl : this.html.querySelector( "#picview-ctrl" ),
		  	close: this.html.querySelector( "#picview-close" ),
		 	scrl : this.html.querySelector( "#picview-scrl" ),
		  	image: this.html.querySelector( "#picview-image" ),
			prev : this.html.querySelector( "#picview-prev" ),
			next : this.html.querySelector( "#picview-next" ),

			pip      : this.html.querySelector( "#picview-pip" ),
			grayscale: this.html.querySelector( "#picview-grayscale" ),
			flipX    : this.html.querySelector( "#picview-flip-x" ),
			flipY    : this.html.querySelector( "#picview-flip-y" ),
		  	zoom     : this.html.querySelector( "#picview-zoom" ),
			zoomNum  : this.html.querySelector( "#picview-zoom-num" )
		};

		if( this.window !== window || ! ( "documentPictureInPicture" in window ) ){
			this.domTree.pip.disabled       = true;
			this.domTree.pip.style.display  = "none";
			this.domTree.prev.style.display = "none";
			this.domTree.next.style.display = "none";
		}

		this.domTree.zoom.min   = this.#zoomSliderMin;
		this.domTree.zoom.max   = this.#zoomSliderMax;
		this.domTree.zoom.value = this.#zoomToSlider( 100 );
		this.domTree.zoom.step  = 1;
	  	this.domTree.zoomNum.textContent = "100%"

		this.domTree.image.style.height = "100%";
		this.domTree.image.style.cursor = "zoom-in";
	  
		this.domTree.root.addEventListener( "click", ( e ) => {
		  if( e.target === this.domTree.root || e.target === this.domTree.scrl || e.target === this.domTree.close ){
			if( this.disableClick ){
				this.disableClick = false;
				return;
			}
		    this.hide();
		    this.setUrl( "" );

			this.fit = true;
			this.setZoom( 100 );
			
			if( this.window !== window ) this.window.close();
		  }
		}, false );

		this.domTree.grayscale.addEventListener( "change", ( e ) => {
			this.domTree.image.style.filter = e.target.checked ? "grayscale(100%)" : "";
		} );

		this.domTree.flipX.addEventListener( "change", ( e ) => {
			let tf = "";
			if( this.domTree.image.style.transform.includes( "scaleY" ) ) tf = "scaleY(-1)";
			if( e.target.checked ) tf += "scaleX(-1)";
			this.domTree.image.style.transform = tf;
		} );

		this.domTree.flipY.addEventListener( "change", ( e ) => {
			let tf = "";
			if( this.domTree.image.style.transform.includes( "scaleX" ) ) tf = "scaleX(-1)";
			if( e.target.checked ) tf += "scaleY(-1)";
			this.domTree.image.style.transform = tf;
		} );

		this.domTree.zoomNum.addEventListener( "click", () => {
			this.setZoom( 100 );
		} );

		this.domTree.zoom.addEventListener( "pointerdown", () => {
			this.#updateFocusRatio( null, null );
		} );
		this.domTree.zoom.addEventListener( "input", () => {
			this.#updateZoom();
	  		this.domTree.zoomNum.textContent = `${this.#sliderToZoom( this.domTree.zoom.valueAsNumber )}%`;
		} );

		this.domTree.scrl.addEventListener( "pointerdown", ( e ) => {
			this.window.getSelection()?.removeAllRanges();
			this.grabStartCoord[0] = e.clientX;
			this.grabStartCoord[1] = e.clientY;
			this.grabScrollBase[0] = e.currentTarget.scrollLeft;
			this.grabScrollBase[1] = e.currentTarget.scrollTop;
			this.grabOffsetBase[0] = this.lastOffset[0];
			this.grabOffsetBase[1] = this.lastOffset[1];
			this.grabbing = true;
			e.target.style.cursor = "grabbing";
		} );
		this.window.document.body.addEventListener( "pointerup", () => {
			this.grabbing = false;
			this.domTree.image.style.cursor = this.fit ? "zoom-in" : "zoom-out";
		} );
		this.domTree.scrl.addEventListener( "pointermove", ( e ) => {
			if( ! this.grabbing ) return;

			const dx = this.grabStartCoord[0] - e.clientX;
			const dy = this.grabStartCoord[1] - e.clientY;

			if( Math.abs( dx ) >= 10 || Math.abs( dy ) >= 10 ){
				this.disableClick = true;
			}

			if( this.fit ){
				if( e.target.tagName !== "IMG" ) return;
				console.log(  "before", this.lastOffset );
				this.lastOffset[0] = this.grabOffsetBase[0] - dx;
				this.lastOffset[1] = this.grabOffsetBase[1] - dy;
				console.log(  "last", this.lastOffset );
				e.target.style.transform = `translate(${this.lastOffset[0]}px, ${this.lastOffset[1]}px)`;
			} else{
				e.currentTarget.scrollLeft = this.grabScrollBase[0] + dx;
				e.currentTarget.scrollTop  = this.grabScrollBase[1] + dy;
			}
		} );
	  
		this.domTree.image.addEventListener( "click", ( e ) => {
			if( this.disableClick ){
				this.disableClick = false;
				return;
			}

			this.fit = ( ! this.fit );

			this.#updateFocusRatio( e.offsetX, e.offsetY );
			this.#updateZoom();
			if( ! this.fit ){
				e.target.style.cursor = "zoom-in";
				e.target.style.transform = `translate(0, 0)`;
			} else{
				e.target.style.cursor = "zoom-out";
				e.target.style.transform = `translate(${this.lastOffset[0]}px, ${this.lastOffset[1]}px)`;
			}
		} );

		this.domTree.prev.addEventListener( "click", ( e ) => this.#moveUrl( e ) );
		this.window.addEventListener( "keydown", ( e ) => {
			if( this.domTree.root.open &&  e.key === "ArrowLeft" ){
				e.preventDefault();
				this.domTree.prev.click();
			}
		} );
		this.domTree.next.addEventListener( "click", ( e ) => this.#moveUrl( e ) );
		this.window.addEventListener( "keydown", ( e ) => {
			if( this.domTree.root.open && e.key === "ArrowRight" ){
				e.preventDefault();
				this.domTree.next.click();
			}
		} );

		this.domTree.pip.addEventListener( "click", () => this.#createPipAsync() );
	}

	async #createPipAsync()
	{
		const pip = await this.window.documentPictureInPicture.requestWindow( { width: 400, height: 400 } );

		[...this.window.document.styleSheets].forEach( ( stylesheet ) => {
			try {
				const cssRules = [...stylesheet.cssRules].map((rule) => rule.cssText).join('');
				const style = this.window.document.createElement('style');
				style.textContent = cssRules;
				pip.document.head.append(style);
			} catch( _e ){
				if( stylesheet.href ){
					const link = this.window.document.createElement('link');
					link.rel = 'stylesheet';
					link.href = stylesheet.href;
					pip.document.head.append(link);
				}
			}
		} );

		if( document.documentElement.dataset.theme ) pip.document.documentElement.dataset.theme = document.documentElement.dataset.theme;

		pip.pipPicView = new PicView( pip );
		pip.pipPicView.setUrl( this.domTree.image.src );
		pip.document.body.appendChild( pip.pipPicView.getRootElement() );
		pip.pipPicView.show();
	}

	#sliderToZoom( slider ){
		const ratio = ( slider - this.#zoomSliderMin ) / ( this.#zoomSliderMax - this.#zoomSliderMin );
		const zoom = this.zoomMin * ( ( this.zoomMax / this.zoomMin ) ** ratio );
		return Math.round( zoom );
	}

	#zoomToSlider( zoom ) {
		const ratio = Math.log( zoom / this.zoomMin ) / Math.log( this.zoomMax / this.zoomMin );
		return Math.round( this.#zoomSliderMin + ratio * ( this.#zoomSliderMax - this.#zoomSliderMin ) );
	}

	#updateFocusRatio( x, y )
	{
		const rect = this.domTree.image.getBoundingClientRect();

		this.focusRatioY = ( y !== null ? y : this.domTree.scrl.scrollTop  + Math.min( this.domTree.image.clientHeight, this.domTree.scrl.clientHeight ) / 2 ) / rect.height;
		this.focusRatioX = ( x !== null ? x : this.domTree.scrl.scrollLeft + Math.min( this.domTree.image.clientWidth, this.domTree.scrl.clientWidth ) / 2 ) / rect.width;
	}

	#updateZoom()
	{
		if( this.zoomRaf ) return;
		
		this.zoomRaf = this.window.requestAnimationFrame( () => {
			const scale = this.#sliderToZoom( this.domTree.zoom.valueAsNumber ) / 100;
			this.domTree.image.style.height = this.fit ? `${100 * scale}%` : `${this.domTree.image.naturalHeight * scale}px`

			const rect = this.domTree.image.getBoundingClientRect();
			this.domTree.scrl.scrollTop     = rect.height * this.focusRatioY - this.domTree.scrl.clientHeight / 2;
			this.domTree.scrl.scrollLeft    = rect.width  * this.focusRatioX - this.domTree.scrl.clientWidth  / 2;

			this.zoomRaf = null;
		} );
	}

	#moveUrl( e )
	{
		const action = e.currentTarget.id === "picview-prev" ? "previous" : "next";

		this.domTree.root.dispatchEvent( new CustomEvent( "pv_move", {
			detail: {
				action: action
			}
		} ) );
	}

	movablePrevNext( prev, next )
	{
		this.domTree.prev.disabled = ! prev;
		this.domTree.next.disabled = ! next;
	}

	getRootElement()
	{
	  	return this.domTree.root;
	}

	show()
	{
	  	this.domTree.root.showModal();
		
		requestAnimationFrame( () => {
			this.#updateFocusRatio( null, null );
		} );
	}

	hide()
	{
	  	this.domTree.root.close();
	}

	setUrl( url )
	{
	  	if( url === "" ){
	    	this.domTree.image.removeAttribute( "src" );
	  	} else{
			this.domTree.root.dispatchEvent( new CustomEvent( "pv_querymovable" ) );
	    	this.domTree.image.src = url;
	  	}
	}
	
	setZoom( zoom )
	{
		this.domTree.zoom.value = this.#zoomToSlider( zoom );
		this.domTree.zoomNum.textContent = `${zoom}%`;
		this.#updateZoom();
	}

	addEventListener( event, cb, flags )
    {
        this.domTree.root.addEventListener( event, cb, flags );
    }

    removeEventListener( event, cb, flags )
    {
        this.domTree.root.removeEventListener( event, cb, flags );
    }
}
