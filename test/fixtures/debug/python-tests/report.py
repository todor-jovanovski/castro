# A program the tests run as a process of its own, which the debugger follows too.
from orders import total

print("report total", total([10, 20]))
