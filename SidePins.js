export default class SidePins
{
	constructor( id )
	{
		this.rootElement    = document.createElement( "div" );
		this.rootElement.id = id;

		this.rootElement.textContent = "TEST";
	}

	getRootElement()
	{
		return this.rootElement;
	}
}