// The app Castro's phone tests run (test/nvim/phone.test.ts): a timer the debugger probes, a field the ui tool types
// into, and a button it taps.
namespace PhoneApp;

public partial class MainPage : ContentPage
{
	int count = 0;
	int ticks = 0;
	Order? last;

	public MainPage()
	{
		InitializeComponent();
		Dispatcher.StartTimer(TimeSpan.FromMilliseconds(200), Tick);
	}

	bool Tick()
	{
		ticks++;
		var order = new Order(ticks, $"customer-{ticks}");
		// Kept off the screen: uiautomator reads a screen only once it stops changing.
		last = order;
		return true;
	}

	void OnCounterClicked(object? sender, EventArgs e)
	{
		count++;
		var name = string.IsNullOrEmpty(NameEntry.Text) ? "nobody" : NameEntry.Text;
		CounterBtn.Text = $"Clicked {count} by {name}";
		Console.WriteLine($"castro-phone-test clicked {count} by {name}");
	}
}

public record Order(int Id, string Customer);
