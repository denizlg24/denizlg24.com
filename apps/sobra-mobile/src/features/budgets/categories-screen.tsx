import { router } from "expo-router";
import { useBudgets, useCategories } from "@/api/sobra";
import { Loaded, PushedScreen, Row, TextAction } from "@/ui";

export function CategoriesScreen() {
  const categories = useCategories();
  const budgets = new Map(
    useBudgets().data?.budgets.map(({ id, name }) => [id, name]),
  );
  return (
    <PushedScreen
      title="Categories"
      right={
        <TextAction
          label="Add"
          hint="Add a category"
          onPress={() => router.push("/edit-category")}
        />
      }
    >
      <Loaded query={categories}>
        {(list) =>
          list.map((category) => (
            <Row
              key={category.id}
              title={category.name}
              detail={
                category.kind === "income"
                  ? "Money in"
                  : category.budgetId
                    ? `${budgets.get(category.budgetId) ?? ""} budget`
                    : "No budget"
              }
              value={
                category.payments === 1
                  ? "1 payment"
                  : `${category.payments} payments`
              }
              valueTone="muted"
              onPress={() => router.push(`/edit-category?id=${category.id}`)}
            />
          ))
        }
      </Loaded>
    </PushedScreen>
  );
}
