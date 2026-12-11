export interface Product {
  id: string;
  name: string;
  price: number; // en FCFA
  unit: string;
  stock: number;
}

export interface Shop {
  id: string;
  name: string;
  city: string;
  area: string;
  hours: string;
  deliveryAreas: string[];
  payment: string[]; // v1 : "livraison" ; plus tard "wave", "orange-money"
  products: Product[];
}

export type OrderStatus = "en_attente" | "acceptee" | "refusee";

export interface Order {
  id: string;
  shopId: string;
  items: { productId: string; name?: string; quantity: number; unitPrice: number }[];
  total: number;
  deliveryArea: string;
  customerNote: string;
  status: OrderStatus;
  createdAt: string;
}
