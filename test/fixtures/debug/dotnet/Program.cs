// A .NET app the debugger's tests attach to: it prices an order every 100 ms, and throws and catches an exception for
// every fifth.
for (var id = 0; ; id++)
{
    var order = new Order(id, $"customer-{id}", [id * 1.5m, 2m]);
    try
    {
        Checks.Check(order);
    }
    catch (InvalidOperationException)
    {
        // Handled, as an app handles a bad request.
    }
    Console.WriteLine($"order {id} total {Pricing.Total(order)}");
    Thread.Sleep(100);
}

record Order(int Id, string Customer, decimal[] Lines);

static class Pricing
{
    public static decimal Total(Order order)
    {
        var sum = order.Lines.Sum();
        var discount = order.Id % 3 == 0 ? 0.1m : 0m;
        return sum * (1 - discount);
    }
}

static class Checks
{
    public static void Check(Order order)
    {
        if (order.Id % 5 == 4) throw new InvalidOperationException($"order {order.Id} has no customer");
    }
}
