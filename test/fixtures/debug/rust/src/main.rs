// A Rust app the debugger's tests attach to: it prices an order every 100 ms.
use std::{thread, time::Duration};

pub struct Order {
    pub id: u32,
    pub customer: String,
    pub lines: Vec<f64>,
}

pub fn total(order: &Order) -> f64 {
    let amount: f64 = order.lines.iter().sum();
    let discount = if order.id % 3 == 0 { 0.1 } else { 0.0 };
    amount * (1.0 - discount)
}

fn main() {
    for id in 0.. {
        let order = Order { id, customer: format!("customer-{id}"), lines: vec![id as f64 * 1.5, 2.0] };
        println!("order {} total {} for {}", id, total(&order), order.customer);
        thread::sleep(Duration::from_millis(100));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn adds_the_lines() {
        let order = Order { id: 1, customer: String::from("a"), lines: vec![3.0, 4.0] };
        assert_eq!(total(&order), 7.0);
    }
}
